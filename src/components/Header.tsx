import { Download, Moon, MoreVertical, Sun, Upload } from 'lucide-react';
import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import type { ThemeMode } from '../lib/storage.ts';

interface HeaderProps {
  theme: ThemeMode;
  onToggleTheme: () => void;
  canInstall: boolean;
  onInstall: () => void;
  onExport: () => void;
  onImportFile: (file: File) => void;
  onResetView?: () => void;
}

export function Header({
  theme,
  onToggleTheme,
  canInstall,
  onInstall,
  onExport,
  onImportFile,
  onResetView,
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

            {menuOpen && (
              <div className="dropdown-menu" role="menu" aria-label="Backup options">
                <button type="button" className="dropdown-item" role="menuitem" onClick={handleExportClick}>
                  <Download size={16} aria-hidden="true" />
                  <span>Export JSON</span>
                </button>
                <button type="button" className="dropdown-item" role="menuitem" onClick={handleImportClick}>
                  <Upload size={16} aria-hidden="true" />
                  <span>Import JSON</span>
                </button>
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
