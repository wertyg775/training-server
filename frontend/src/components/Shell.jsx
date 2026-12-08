import React from 'react';

// Shared chrome for every page: the brand bar and the main navigation.
// Icons are drawn for this product's nouns (code, runs, containers,
// checkpoints, the GPU) rather than generic glyphs.

const ICONS = {
  projects: (
    <>
      <path d="M3 5.5h5l1.6 1.8H17v8.2H3Z" />
      <path d="m8.2 10.2-1.6 1.6 1.6 1.6M11.8 10.2l1.6 1.6-1.6 1.6" />
    </>
  ),
  'training-jobs': (
    <>
      <path d="M3 3v14h14" />
      <path d="M5.5 5.5c1.4 5.6 3.6 8 6.2 8.4 1.6.3 3.2.1 4.8-.4" />
    </>
  ),
  executions: (
    <>
      <rect x="3" y="4" width="14" height="12" rx="2" />
      <path d="m8.4 7.6 4 2.4-4 2.4Z" />
    </>
  ),
  outputs: (
    <>
      <path d="m10 3 7 3.6-7 3.6-7-3.6Z" />
      <path d="m3 10.2 7 3.6 7-3.6M3 13.6l7 3.6 7-3.6" />
    </>
  ),
  monitoring: (
    <>
      <rect x="5" y="5" width="10" height="10" rx="1.5" />
      <rect x="8" y="8" width="4" height="4" rx=".5" />
      <path d="M8 2.5V5M12 2.5V5M8 15v2.5M12 15v2.5M2.5 8H5M2.5 12H5M15 8h2.5M15 12h2.5" />
    </>
  ),
  settings: (
    <>
      <path d="M4 6h12M4 14h12" />
      <circle cx="8" cy="6" r="1.8" />
      <circle cx="12.5" cy="14" r="1.8" />
    </>
  ),
};

const NAV = [
  { page: 'projects', label: 'Projects' },
  { page: 'training-jobs', label: 'Training Jobs' },
  { page: 'executions', label: 'Executions' },
  { page: 'outputs', label: 'Outputs' },
  { page: 'monitoring', label: 'Monitoring' },
  { page: 'settings', label: 'Settings', disabled: true },
];

export function AppHeader() {
  return (
    <header className="brand">
      <svg className="brand-mark" viewBox="0 0 28 20" aria-hidden="true">
        <path className="brand-mark-axis" d="M2 2v16h24" />
        <path
          className="brand-mark-curve"
          d="M4.5 3.5c1 4.2 2.2 6.8 3.6 7.6 1-.6 1.4.9 2.6 1.4 1.5.6 2.1-.5 3.3.4 1.5 1 3 1.2 4.6 1.3 1.8.1 3.6 0 5.4-.2"
        />
      </svg>
      <span>Training Server</span>
    </header>
  );
}

export function AppNav({ active, onNavigate }) {
  return (
    <aside className="sidebar">
      <nav className="nav" aria-label="Main">
        {NAV.map((item) => {
          const current = item.page === active;

          return (
            <a
              key={item.page}
              className={['nav-item', current && 'active', item.disabled && 'nav-item-disabled']
                .filter(Boolean)
                .join(' ')}
              href="#"
              aria-current={current ? 'page' : undefined}
              aria-disabled={item.disabled || undefined}
              onClick={(event) => {
                event.preventDefault();
                if (!item.disabled && onNavigate) onNavigate(item.page);
              }}
            >
              <svg className="nav-icon" viewBox="0 0 20 20" aria-hidden="true">
                {ICONS[item.page]}
              </svg>
              {item.label}
            </a>
          );
        })}
      </nav>
    </aside>
  );
}
