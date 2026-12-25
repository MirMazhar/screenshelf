import { useCallback, useEffect, useRef, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

const UPDATE_THROTTLE_MS = 5 * 60 * 1000;

export function usePwa(onUpdateToast?: (message: string) => void) {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone === true
    );
  });

  const [isIos] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const ua = window.navigator.userAgent;
    return /iPad|iPhone|iPod/.test(ua) && !('MSStream' in window);
  });

  const lastCheckRef = useRef<number>(0);
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);

  useRegisterSW({
    immediate: true,
    onRegisteredSW(_swScriptUrl, registration) {
      if (!registration) return;
      registrationRef.current = registration;
    },
    onNeedRefresh() {
      onUpdateToast?.('Updating ScreenShelf to the latest version…');
    },
    onRegisterError() {
      // Quietly ignore in environments without SW support (e.g. private browsing).
    },
  });

  useEffect(() => {
    const checkForUpdate = () => {
      const reg = registrationRef.current;
      if (!reg) return;
      const now = Date.now();
      if (now - lastCheckRef.current < UPDATE_THROTTLE_MS) return;
      lastCheckRef.current = now;
      reg.update().catch(() => {
        // Ignore transient offline errors
      });
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkForUpdate();
      }
    };

    window.addEventListener('focus', checkForUpdate);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('focus', checkForUpdate);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(display-mode: standalone)');
    const handleDisplayChange = (event: MediaQueryListEvent) => {
      setIsStandalone(event.matches);
    };

    const handleBeforeInstall = (event: Event) => {
      event.preventDefault();
      setDeferredPrompt(event as BeforeInstallPromptEvent);
    };

    const handleInstalled = () => {
      setDeferredPrompt(null);
      setIsStandalone(true);
    };

    mediaQuery.addEventListener('change', handleDisplayChange);
    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    window.addEventListener('appinstalled', handleInstalled);

    return () => {
      mediaQuery.removeEventListener('change', handleDisplayChange);
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleInstalled);
    };
  }, []);

  const canInstall = !isStandalone && (deferredPrompt !== null || isIos);

  const promptInstall = useCallback(async (): Promise<'accepted' | 'dismissed' | 'ios-hint' | 'unavailable'> => {
    if (deferredPrompt) {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      setDeferredPrompt(null);
      return choice.outcome;
    }
    if (isIos && !isStandalone) {
      return 'ios-hint';
    }
    return 'unavailable';
  }, [deferredPrompt, isIos, isStandalone]);

  return {
    canInstall,
    isStandalone,
    isIos,
    promptInstall,
  };
}

const SOCIAL_VIDEO_HOSTS = new Set([
  'instagram.com',
  'www.instagram.com',
  'm.instagram.com',
  'instagr.am',
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'youtu.be',
  'tiktok.com',
  'www.tiktok.com',
  'vm.tiktok.com',
  'vt.tiktok.com',
  'x.com',
  'www.x.com',
  'twitter.com',
  'www.twitter.com',
  'facebook.com',
  'www.facebook.com',
  'fb.watch',
]);

const SOCIAL_URL_TOKEN_PATTERN =
  /(?:https?:\/\/|www\.)[^\s<>"{}|\\^`]+|\b(?:instagram\.com|instagr\.am|youtube\.com|youtu\.be|tiktok\.com|vm\.tiktok\.com|vt\.tiktok\.com|x\.com|twitter\.com|facebook\.com|fb\.watch)\/[^\s<>"{}|\\^`]+/gi;

function isSupportedSocialHost(hostname: string): boolean {
  return SOCIAL_VIDEO_HOSTS.has(hostname.toLowerCase());
}

/**
 * Extracts the first supported social video URL from freeform text or pasted input.
 * Supports `https://` links as well as scheme-less `www.` or bare domain links.
 */
export function extractSocialVideoUrl(text: string): string | null {
  if (!text) return null;

  SOCIAL_URL_TOKEN_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SOCIAL_URL_TOKEN_PATTERN.exec(text)) !== null) {
    const rawCandidate = match[0].replace(/[.,)!?;:'"\]}]+$/g, '');
    if (!rawCandidate) continue;

    const withScheme = /^https?:\/\//i.test(rawCandidate)
      ? rawCandidate
      : `https://${rawCandidate}`;

    try {
      const parsed = new URL(withScheme);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') continue;
      if (parsed.username !== '' || parsed.password !== '' || parsed.port !== '') continue;
      if (!isSupportedSocialHost(parsed.hostname)) continue;
      const normalizedPath = parsed.pathname.replace(/\/+$/, '') || '/';
      if (normalizedPath.length < 2) continue;
      return parsed.toString();
    } catch {
      continue;
    }
  }

  return null;
}

export type SharedPayload =
  | { kind: 'reel-url'; url: string }
  | { kind: 'search'; query: string };

function cleanSharedSearchQuery(sharedTitle: string, sharedText: string): string | null {
  const candidate = [sharedTitle, sharedText]
    .map((part) =>
      part
        .replace(/(?:https?:\/\/|www\.)\S+/gi, ' ')
        .replace(/\b(?:instagram\.com|instagr\.am)\/\S+/gi, ' ')
        .trim()
    )
    .find((part) => part.length > 0);

  if (!candidate) return null;

  // Strip common sharing noise like hashtags, quotes, and leading prompts.
  const cleaned = candidate
    .replace(/#[\w]+/g, ' ')
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .replace(/^(?:watch|check\s+out|recommended(?:\s+(?:movie|film))?)\b[:\s-]*/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  return (cleaned || candidate).slice(0, 80);
}

/**
 * Extracts either a social reel URL or a likely movie search query from Web Share Target
 * query params (`?shared_title=...&shared_text=...&shared_url=...`) and cleans the URL bar.
 */
export function readSharedPayloadFromUrl(): SharedPayload | null {
  if (typeof window === 'undefined') return null;

  const params = new URLSearchParams(window.location.search);
  const sharedTitle = params.get('shared_title') ?? '';
  const sharedText = params.get('shared_text') ?? '';
  const sharedUrl = params.get('shared_url') ?? '';

  if (!sharedTitle && !sharedText && !sharedUrl) {
    return null;
  }

  // Clear share params immediately so refreshing doesn't re-trigger import/search.
  params.delete('shared_title');
  params.delete('shared_text');
  params.delete('shared_url');
  const nextQuery = params.toString();
  const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash}`;
  window.history.replaceState({}, '', nextUrl);

  const reelUrl =
    extractSocialVideoUrl(sharedUrl) ??
    extractSocialVideoUrl(sharedText) ??
    extractSocialVideoUrl(sharedTitle);

  if (reelUrl) {
    return { kind: 'reel-url', url: reelUrl };
  }

  const query = cleanSharedSearchQuery(sharedTitle, sharedText);
  return query ? { kind: 'search', query } : null;
}

/**
 * Extracts a likely movie title from Web Share Target URL query params
 * (`?shared_title=...&shared_text=...&shared_url=...`) and cleans the URL bar.
 */
export function readSharedQueryFromUrl(): string | null {
  const payload = readSharedPayloadFromUrl();
  return payload && payload.kind === 'search' ? payload.query : null;
}
