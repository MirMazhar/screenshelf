import { Download, LogIn, LogOut, Moon, MoreVertical, RefreshCw, Sun, Upload, User } from 'lucide-react';
import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import type { AuthUser } from '../../shared/types.ts';
import type { ThemeMode } from '../lib/storage.ts';

interface HeaderProps {
  theme: ThemeMode;
  onToggleTheme: () => void;
  canInstall: boolean;
  onInstall: () => void;
  onExport: () => void;
  onImportFile: (file: File) => void;
  onResetView?: () => void;
  user: AuthUser | null;
  cloudEnabled: boolean;
  syncing: boolean;
  onOpenAuth: () => void;
  onSyncNow: () => void;
  onLogout: () => void;
  pendingEnrichCount?: number;
  enrichingAll?: boolean;
  onEnrichShelf?: () => void;
}

export function Header({
  theme,
  onToggleTheme,
  canInstall,
  onInstall,
  onExport,
  onImportFile,
  onResetView,
  user,
  cloudEnabled,
  syncing,
  onOpenAuth,
  onSyncNow,
  onLogout,
  pendingEnrichCount = 0,
  enrichingAll = false,
  onEnrichShelf,
}: HeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement>(null);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!menuOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setMenuOpen(false);
        menuBtnRef.current?.focus();
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) {
      onImportFile(file);
    }
  };

  const handleExportClick = () => {
    setMenuOpen(false);
    onExport();
  };

  const handleImportClick = () => {
    setMenuOpen(false);
    fileInputRef.current?.click();
  };

  const handleSyncClick = () => {
    setMenuOpen(false);
    onSyncNow();
  };

  const handleEnrichClick = () => {
    setMenuOpen(false);
    onEnrichShelf?.();
  };

  const handleLogoutClick = () => {
    setMenuOpen(false);
    onLogout();
  };

  return (
    <header className="app-header">
      <div className="container header-inner">
        <a
          href="#top"
          className="brand-link"
          onClick={(event) => {
            if (onResetView) {
              event.preventDefault();
              onResetView();
            }
          }}
        >
          <img src="/favicon.svg" alt="" className="brand-mark" width={28} height={28} />
          <span className="brand-wordmark">ScreenShelf</span>
        </a>

        <div className="header-actions">
          {canInstall && (
            <button
              type="button"
              className="icon-btn icon-btn--outlined"
              onClick={onInstall}
              aria-label="Install ScreenShelf app"
            >
              <Download size={16} aria-hidden="true" />
              <span className="btn-label-desktop">Install</span>
            </button>
          )}

          {!user && cloudEnabled && (
            <button
              type="button"
              className="icon-btn icon-btn--outlined"
              onClick={onOpenAuth}
              aria-label="Sign in"
            >
              <LogIn size={16} aria-hidden="true" />
              <span>Sign in</span>
            </button>
          )}

          <button
            type="button"
            className="icon-btn icon-btn--square"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          >
            {theme === 'dark' ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}
          </button>

          <div className="menu-wrap" ref={menuWrapRef}>
            {user ? (
              <button
                ref={menuBtnRef}
                type="button"
                className="icon-btn icon-btn--outlined account-btn"
                onClick={() => setMenuOpen((prev) => !prev)}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-label={`Account menu for @${user.username}`}
                title={`@${user.username}`}
              >
                {syncing ? (
                  <RefreshCw size={15} className="spin" aria-hidden="true" />
                ) : (
                  <User size={15} aria-hidden="true" />
                )}
                <span className="account-username">@{user.username}</span>
              </button>
            ) : (
              <button
                ref={menuBtnRef}
                type="button"
                className="icon-btn icon-btn--square"
                onClick={() => setMenuOpen((prev) => !prev)}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-label="Backup options"
                title="Backup options"
              >
                <MoreVertical size={18} aria-hidden="true" />
              </button>
            )}

            {menuOpen && (
              <div
                className="dropdown-menu"
                role="menu"
                aria-label={user ? 'Account and backup options' : 'Backup options'}
              >
                {user && (
                  <button
                    type="button"
                    className="dropdown-item"
                    role="menuitem"
                    onClick={handleSyncClick}
                    disabled={syncing}
                  >
                    <RefreshCw size={16} className={syncing ? 'spin' : undefined} aria-hidden="true" />
                    <span>{syncing ? 'Syncing…' : 'Sync now'}</span>
                  </button>
                )}
                {onEnrichShelf && (
                  <button
                    type="button"
                    className="dropdown-item"
                    role="menuitem"
                    onClick={handleEnrichClick}
                    disabled={enrichingAll}
                  >
                    <RefreshCw size={16} className={enrichingAll ? 'spin' : undefined} aria-hidden="true" />
                    <span>
                      {enrichingAll
                        ? 'Updating details…'
                        : pendingEnrichCount > 0
                          ? `Update movie details (${pendingEnrichCount})`
                          : 'Refresh all details'}
                    </span>
                  </button>
                )}
                <button type="button" className="dropdown-item" role="menuitem" onClick={handleExportClick}>
                  <Download size={16} aria-hidden="true" />
                  <span>Export JSON</span>
                </button>
                <button type="button" className="dropdown-item" role="menuitem" onClick={handleImportClick}>
                  <Upload size={16} aria-hidden="true" />
                  <span>Import JSON</span>
                </button>
                {user && (
                  <>
                    <div className="dropdown-divider" role="separator" />
                    <button
                      type="button"
                      className="dropdown-item dropdown-item--danger"
                      role="menuitem"
                      onClick={handleLogoutClick}
                    >
                      <LogOut size={16} aria-hidden="true" />
                      <span>Sign out</span>
                    </button>
                  </>
                )}
              </div>
            )}

            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="sr-only"
              onChange={handleFileChange}
              tabIndex={-1}
            />
          </div>
        </div>
      </div>
    </header>
  );
}
