import { useState } from 'react';
import { AskTab } from './tabs/AskTab';
import { LibraryTab } from './tabs/LibraryTab';
import { SearchTab } from './tabs/SearchTab';
import { SettingsTab } from './tabs/SettingsTab';

const TABS = ['Ask', 'Search', 'Library', 'Settings'] as const;
type Tab = (typeof TABS)[number];

export function App() {
  const [tab, setTab] = useState<Tab>('Ask');
  return (
    <div className="app">
      <header>
        <h1>Recall</h1>
        <nav role="tablist">
          {TABS.map((t) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              className={tab === t ? 'active' : ''}
              onClick={() => setTab(t)}
            >
              {t}
            </button>
          ))}
        </nav>
      </header>
      <main>
        {/* Keep Ask mounted so a running agent isn't cancelled by switching tabs. */}
        <div hidden={tab !== 'Ask'}>
          <AskTab />
        </div>
        {tab === 'Search' && <SearchTab />}
        {tab === 'Library' && <LibraryTab />}
        {tab === 'Settings' && <SettingsTab />}
      </main>
    </div>
  );
}
