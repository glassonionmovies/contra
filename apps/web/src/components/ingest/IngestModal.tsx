/**
 * components/ingest/IngestModal.tsx — The 3-Tab Ingestion & Reconciliation Helper
 * (Security Prices · Transactions · Holdings Baseline).
 */
import { useState } from 'react';
import { Modal, Tabs } from '../ui';
import { BaselineTab } from './BaselineTab';
import { PricesTab } from './PricesTab';
import { TransactionsTab } from './TransactionsTab';

type Tab = 'prices' | 'tx' | 'base';

export function IngestModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>('prices');
  return (
    <Modal open={open} onClose={onClose} wide title="Ingest / Prompts" subtitle="Copy a prompt → run it in your own LLM/offline tool → paste the CSV or JSON back. Nothing here calls the network.">
      <div className="px-5 pt-2">
        <Tabs
          label="Ingestion steps"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'prices', label: '1 · Security Prices' },
            { value: 'tx', label: '2 · Transactions' },
            { value: 'base', label: '3 · Holdings Baseline' },
          ]}
        />
      </div>
      {tab === 'prices' && <PricesTab />}
      {tab === 'tx' && <TransactionsTab />}
      {tab === 'base' && <BaselineTab />}
    </Modal>
  );
}
