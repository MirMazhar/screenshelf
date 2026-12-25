import { Eye, EyeOff, Loader2, X } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import type { AuthUser } from '../../shared/types.ts';
import { loginApi, registerApi } from '../lib/api.ts';

type AuthMode = 'login' | 'register';

const USERNAME_PATTERN = /^[a-z0-9_.-]{3,30}$/;

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAuthenticated: (user: AuthUser) => void;
}

export function AuthModal({ isOpen, onClose, onAuthenticated }: AuthModalProps) {
  const [mode, setMode] = useState<AuthMode>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [usernameError, setUsernameError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const usernameInputRef = useRef<HTMLInputElement>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const submittingRef = useRef(submitting);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    submittingRef.current = submitting;
  }, [submitting]);

  useEffect(() => {
    if (!isOpen) return;

    setMode('login');
    setUsername('');
    setPassword('');
    setConfirmPassword('');
    setShowPassword(false);
    setUsernameError(null);
    setPasswordError(null);
    setConfirmError(null);
    setFormError(null);
    setSubmitting(false);

    lastFocusedRef.current = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = window.setTimeout(() => {
      usernameInputRef.current?.focus();
    }, 10);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submittingRef.current) {
        event.preventDefault();
        onCloseRef.current();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.body.style.overflow = prevOverflow;
      document.removeEventListener('keydown', handleKeyDown);
      lastFocusedRef.current?.focus();
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const handleModeChange = (nextMode: AuthMode) => {
    if (submitting || mode === nextMode) return;
    setMode(nextMode);
    setConfirmPassword('');
    setUsernameError(null);
    setPasswordError(null);
    setConfirmError(null);
    setFormError(null);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;

    const cleanUsername = username.trim().toLowerCase();
    let hasError = false;

    setFormError(null);

    if (!USERNAME_PATTERN.test(cleanUsername)) {
      setUsernameError('Use 3–30 characters: lowercase letters, numbers, . _ -');
      hasError = true;
    } else {
      setUsernameError(null);
    }

    if (password.length < 8 || password.length > 128) {
      setPasswordError('Password must be 8–128 characters.');
      hasError = true;
    } else {
      setPasswordError(null);
    }

    if (mode === 'register') {
      if (confirmPassword !== password) {
        setConfirmError('Passwords do not match.');
        hasError = true;
      } else {
        setConfirmError(null);
      }
    } else {
      setConfirmError(null);
    }

    if (hasError) return;

    setSubmitting(true);
    try {
      const user =
        mode === 'register'
          ? await registerApi(cleanUsername, password)
          : await loginApi(cleanUsername, password);
      onAuthenticated(user);
    } catch (err) {
      setFormError(
        err instanceof Error
          ? err.message
          : mode === 'register'
            ? 'Could not create account. Please try again.'
            : 'Could not sign in. Please try again.'
      );
      setSubmitting(false);
    }
  };

  return (
    <div
      className="modal-backdrop modal-backdrop--center"
      onClick={(event) => {
        if (event.target === event.currentTarget && !submitting) {
          onClose();
        }
      }}
    >
      <div
        className="dialog-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-modal-title"
      >
        <div className="panel-header">
          <h2 id="auth-modal-title" className="panel-title">
            {mode === 'login' ? 'Sign in' : 'Create account'}
          </h2>
          <button
            type="button"
            className="icon-btn icon-btn--square"
            onClick={() => {
              if (!submitting) onClose();
            }}
            disabled={submitting}
            aria-label="Close sign in dialog"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <form
          onSubmit={(event) => void handleSubmit(event)}
          noValidate
          style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}
        >
          <div className="panel-body">
            <div className="segmented auth-segmented" role="group" aria-label="Account mode">
              <button
                type="button"
                className="segmented-btn"
                aria-pressed={mode === 'login'}
                disabled={submitting}
                onClick={() => handleModeChange('login')}
              >
                Sign In
              </button>
              <button
                type="button"
                className="segmented-btn"
                aria-pressed={mode === 'register'}
                disabled={submitting}
                onClick={() => handleModeChange('register')}
              >
                Create Account
              </button>
            </div>

            <p className="auth-intro">
              Sync your watchlist between your phone and laptop. Any titles saved on this device will merge in automatically.
            </p>

            {formError && (
              <div className="auth-error-banner" role="alert">
                {formError}
              </div>
            )}

            <div className="field">
              <label htmlFor="auth-username" className="field-label">
                Username
              </label>
              <input
                ref={usernameInputRef}
                id="auth-username"
                type="text"
                className="input"
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                maxLength={30}
                value={username}
                disabled={submitting}
                onChange={(event) => {
                  setUsername(event.target.value);
                  if (usernameError) setUsernameError(null);
                  if (formError) setFormError(null);
                }}
                placeholder="alex.chen"
                required
                aria-invalid={usernameError ? 'true' : undefined}
                aria-describedby="auth-username-hint"
              />
              <p id="auth-username-hint" className="field-hint">
                3–30 chars: letters, numbers, . _ -
              </p>
              {usernameError && (
                <p className="field-error" role="alert">
                  {usernameError}
                </p>
              )}
            </div>

            <div className="field">
              <label htmlFor="auth-password" className="field-label">
                Password
              </label>
              <div className="password-input-wrap">
                <input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  className="input password-input"
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  maxLength={128}
                  value={password}
                  disabled={submitting}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    if (passwordError) setPasswordError(null);
                    if (formError) setFormError(null);
                  }}
                  placeholder="At least 8 characters"
                  required
                  aria-invalid={passwordError ? 'true' : undefined}
                />
                <button
                  type="button"
                  className="password-toggle-btn"
                  onClick={() => setShowPassword((prev) => !prev)}
                  disabled={submitting}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                >
                  {showPassword ? (
                    <EyeOff size={16} aria-hidden="true" />
                  ) : (
                    <Eye size={16} aria-hidden="true" />
                  )}
                </button>
              </div>
              {passwordError && (
                <p className="field-error" role="alert">
                  {passwordError}
                </p>
              )}
            </div>

            {mode === 'register' && (
              <div className="field">
                <label htmlFor="auth-confirm-password" className="field-label">
                  Confirm password
                </label>
                <input
                  id="auth-confirm-password"
                  type={showPassword ? 'text' : 'password'}
                  className="input"
                  autoComplete="new-password"
                  maxLength={128}
                  value={confirmPassword}
                  disabled={submitting}
                  onChange={(event) => {
                    setConfirmPassword(event.target.value);
                    if (confirmError) setConfirmError(null);
                    if (formError) setFormError(null);
                  }}
                  placeholder="Re-enter your password"
                  required
                  aria-invalid={confirmError ? 'true' : undefined}
                />
                {confirmError && (
                  <p className="field-error" role="alert">
                    {confirmError}
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="panel-footer">
            <button
              type="button"
              className="btn btn--secondary"
              onClick={onClose}
              disabled={submitting}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn--primary" disabled={submitting}>
              {submitting && <Loader2 size={16} className="spin" aria-hidden="true" />}
              <span>{mode === 'login' ? 'Sign In' : 'Create Account'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
