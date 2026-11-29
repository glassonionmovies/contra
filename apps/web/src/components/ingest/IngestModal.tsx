/**
 * components/ingest/IngestModal.tsx — Ingestion & Reconciliation Helper
 * (Master Prompt · Security Prices · Transactions · Holdings Baseline · Export Guide).
 */
import { useState } from 'react';
import { Modal, Tabs } from '../ui';
import { BaselineTab } from './BaselineTab';
import { MasterPromptTab } from './MasterPromptTab';
import { PricesTab } from './PricesTab';
import { ProviderHelpTab } from './ProviderHelpTab';
import { TransactionsTab } from './TransactionsTab';

type Tab = 'master' | 'prices' | 'tx' | 'base' | 'help';

export function IngestModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>('master');
  return (
    <Modal open={open} onClose={onClose} wide title="Ingest / Prompts" subtitle="Copy the Master Prompt → run it in your LLM with statements/screenshots → paste the verified CSVs back into tabs 1–3.">
      <div className="px-5 pt-2">
        <Tabs
          label="Ingestion steps"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'master', label: '★ Master Prompt' },
            { value: 'prices', label: '1 · Security Prices' },
            { value: 'tx', label: '2 · Transactions' },
            { value: 'base', label: '3 · Holdings Baseline' },
            { value: 'help', label: '4 · Export Guide' },
          ]}
        />
      </div>
      {tab === 'master' && <MasterPromptTab />}
      {tab === 'prices' && <PricesTab />}
      {tab === 'tx' && <TransactionsTab />}
      {tab === 'base' && <BaselineTab />}
      {tab === 'help' && <ProviderHelpTab />}
    </Modal>
  );
}
