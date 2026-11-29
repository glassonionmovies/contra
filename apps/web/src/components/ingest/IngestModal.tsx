/**
 * components/ingest/IngestModal.tsx — The 3-Tab Ingestion & Reconciliation Helper
 * (Security Prices · Transactions · Holdings Baseline).
 */
import { useState } from 'react';
import { Modal, Tabs } from '../ui';
import { BaselineTab } from './BaselineTab';
import { PricesTab } from './PricesTab';
import { ProviderHelpTab } from './ProviderHelpTab';
import { TransactionsTab } from './TransactionsTab';

type Tab = 'prices' | 'tx' | 'base' | 'help';

export function IngestModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>('prices');
  return (
    <Modal open={open} onClose={onClose} wide title="Ingest / Prompts" subtitle="Copy a prompt → run it in your own LLM/offline tool → paste the CSV or JSON back. Nothing here sends your personal data.">
      <div className="px-5 pt-2">
        <Tabs
          label="Ingestion steps"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'prices', label: '1 · Security Prices' },
            { value: 'tx', label: '2 · Transactions' },
            { value: 'base', label: '3 · Holdings Baseline' },
            { value: 'help', label: '4 · Export Guide' },
          ]}
        />
      </div>
      {tab === 'prices' && <PricesTab />}
      {tab === 'tx' && <TransactionsTab />}
      {tab === 'base' && <BaselineTab />}
      {tab === 'help' && <ProviderHelpTab />}
    </Modal>
  );
}
