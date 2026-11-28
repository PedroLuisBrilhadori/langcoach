import { useState } from 'react';

import { Config } from './components/Config.js';
import { Inbox } from './components/Inbox.js';
import { Progress } from './components/Progress.js';

const TABS = [
  { id: 'inbox', label: 'Inbox' },
  { id: 'config', label: 'Configuração' },
  { id: 'progress', label: 'Progresso' },
] as const;
type TabId = (typeof TABS)[number]['id'];

function tabFromHash(): TabId {
  const h = location.hash.replace(/^#/, '');
  return TABS.find((t) => t.id === h)?.id ?? 'inbox';
}

export default function App() {
  const [tab, setTab] = useState<TabId>(tabFromHash);

  function go(id: TabId) {
    setTab(id);
    history.replaceState(null, '', `#${id}`);
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-6">
      <header className="mb-6">
        <h1 className="text-xl font-semibold text-zinc-900">langcoach</h1>
        <p className="text-sm text-zinc-500">Coach de idiomas para quem escreve com agentes</p>
        <nav className="mt-3 flex gap-1 border-b border-zinc-200">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => go(t.id)}
              aria-current={tab === t.id ? 'page' : undefined}
              className={
                '-mb-px border-b-2 px-3 py-2 text-sm ' +
                (tab === t.id
                  ? 'border-zinc-800 font-medium text-zinc-900'
                  : 'border-transparent text-zinc-500 hover:text-zinc-800')
              }
            >
              {t.label}
            </button>
          ))}
        </nav>
      </header>
      {tab === 'inbox' && <Inbox />}
      {tab === 'config' && <Config />}
      {tab === 'progress' && <Progress />}
    </div>
  );
}
