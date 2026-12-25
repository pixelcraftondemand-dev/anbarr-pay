import React, { useEffect, useState } from 'react';
import { formatWhen } from '../../lib/activity';
import { api, formatSLE, type AgentDetails } from '../../lib/api';
import { isCompleteNumber } from '../../lib/networks';
import { firstName } from '../../lib/safePay';
import type { AgentDesk, AgentListing, DirectoryUser, LedgerTransaction, ScreenProps, WorkspaceSnapshot } from '../../types';
import { FindPerson, showPhone } from '../FindPerson';
import { PayFlow } from '../PayFlow';
import { QrScanner } from '../QrScanner';
import { BigCode, Empty, Field, inputLook, List, MainButton, Notice, Page, QuietButton, Row, Switch, Waiting } from '../ui';

/** Shops where people put cash into their wallet or take it out, and the desk of somebody who is one. */
export const AgentsScreen: React.FC<ScreenProps> = (props) => {
  const { snapshot, onBack, onSnapshotUpdate } = props;
  const desk = snapshot.agent;
  const isAgent = desk?.status === 'approved';
  const [view, setView] = useState<'start' | 'find' | 'details'>('start');

  if (view === 'details') {
    return <DetailsForm desk={desk} snapshot={snapshot} onBack={() => setView('start')} onOpen={props.onOpen} onSnapshotUpdate={onSnapshotUpdate} />;
  }
  if (isAgent && view === 'start') {
    return <Desk {...props} desk={desk} onFind={() => setView('find')} onDetails={() => setView('details')} />;
  }
  return <FindAgent {...props} onBack={isAgent ? () => setView('start') : onBack} inner={isAgent} onApply={() => setView('details')} />;
};

const FindAgent: React.FC<ScreenProps & { inner: boolean; onApply: () => void }> = ({
  snapshot,
  onOpen,
  onBack,
  onDone,
  onSnapshotUpdate,
  inner,
  onApply,
}) => {
  const [agents, setAgents] = useState<AgentListing[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [where, setWhere] = useState('');
  const [scanning, setScanning] = useState(false);
  const [agent, setAgent] = useState<AgentListing | null>(null);
  const [cashOut, setCashOut] = useState(false);
  const desk = snapshot.agent;

  useEffect(() => {
    let gone = false;
    setProblem(null);
    api
      .listAgents()
      .then((found) => !gone && setAgents(found.agents))
      .catch((err: Error) => !gone && setProblem(err.message));
    return () => {
      gone = true;
    };
  }, [tries]);

  if (agent && cashOut) {
    return (
      <PayFlow
        snapshot={snapshot}
        onSnapshotUpdate={onSnapshotUpdate}
        onOpen={onOpen}
        onBack={() => setCashOut(false)}
        onDone={onDone}
        plan={{
          title: 'Take out cash',
          hint: 'Do this at the shop, when the agent has your cash ready.',
          to: { name: agent.shopName, detail: agent.area, icon: 'storefront' },
          confirm: `Take cash from ${agent.shopName}`,
          action: 'transfer',
          target: `agent-out:${agent.handle}`,
          send: ({ amount, scaToken, key }) => api.agentCashOut({ agent: agent.handle, amount, scaToken, idempotencyKey: key }),
          done: (amount, { transaction }) => ({
            title: `Take your ${formatSLE(amount)}`,
            detail: 'The agent sees the same code on their phone. Count the cash before you go.',
            extra: transaction?.receiptToken && <BigCode label="Show this code to the agent" code={transaction.receiptToken} />,
          }),
        }}
      />
    );
  }

  if (agent) {
    return (
      <Page title={agent.shopName} hint={`${agent.address}, ${agent.area}`} onBack={() => setAgent(null)} inner>
        <div className="space-y-6">
          {!agent.isOpen && <Notice tone="careful">This agent is closed now. Call them before you go.</Notice>}
          <MainButton missing={!agent.isOpen && 'This agent is closed now.'} onClick={() => setCashOut(true)}>
            Take out cash here
          </MainButton>
          <QuietButton onClick={() => onOpen('receive')}>Put cash in: show them my code</QuietButton>
          <List>
            <Row icon="call" title={showPhone(agent.phone)} detail="Call the agent" href={`tel:${agent.phone}`} />
            {agent.hours && <Row icon="schedule" title={agent.hours} detail="When they are open" />}
          </List>
        </div>
      </Page>
    );
  }

  const wanted = where.trim().toLowerCase();
  const shown = (agents ?? []).filter((one) => `${one.area} ${one.shopName} ${one.address}`.toLowerCase().includes(wanted));

  return (
    <Page title="Agents" hint="Put cash in or take cash out at these shops. No fee." onBack={onBack} inner={inner}>
      <div className="space-y-6">
        {problem ? (
          <div className="space-y-4">
            <Notice tone="bad">{problem}</Notice>
            <QuietButton onClick={() => setTries((n) => n + 1)}>Try again</QuietButton>
          </div>
        ) : !agents ? (
          <Waiting>Looking for agents…</Waiting>
        ) : agents.length === 0 ? (
          <>
            <Empty>There are no agents yet. For cash now, send your money to Orange Money or Afrimoney.</Empty>
            <QuietButton onClick={() => onOpen('cash-out')}>Cash out</QuietButton>
          </>
        ) : (
          <>
            {agents.length > 5 && (
              <Field id="agent-where" label="Where are you?">
                <input
                  id="agent-where"
                  type="text"
                  autoComplete="off"
                  value={where}
                  onChange={(e) => setWhere(e.target.value)}
                  placeholder="Lumley, Bo, Makeni…"
                  className={inputLook}
                />
              </Field>
            )}
            {shown.length === 0 ? (
              <Empty>No agent in “{where.trim()}”. Try a town or area near you.</Empty>
            ) : (
              <List>
                {shown.slice(0, 30).map((one) => (
                  <Row
                    key={one.handle}
                    icon="storefront"
                    title={one.shopName}
                    detail={`${one.area} · ${one.address}`}
                    end={
                      <span className={`shrink-0 text-[15px] font-semibold ${one.isOpen ? 'text-success' : 'text-ink-subtle'}`}>
                        {one.isOpen ? 'Open' : 'Closed'}
                      </span>
                    }
                    onClick={() => setAgent(one)}
                  />
                ))}
              </List>
            )}
            <List>
              <Row icon="qr_code_scanner" title="At the agent now?" detail="Scan their code" onClick={() => setScanning(true)} />
            </List>
          </>
        )}

        {desk?.status === 'waiting' ? (
          <Notice>You asked to be an agent. We are checking your shop and will call {showPhone(desk.phone)}.</Notice>
        ) : desk?.status === 'paused' ? (
          <Notice tone="careful">Your agent desk is paused{desk.reason ? `: ${desk.reason}` : '.'} Contact us from the Help page.</Notice>
        ) : desk?.status === 'approved' ? null : (
          <List>
            <Row
              icon="add_business"
              title="Become an agent"
              detail={desk?.status === 'declined' ? `We could not accept you${desk.reason ? `: ${desk.reason}` : '.'}` : 'Serve people from your shop'}
              onClick={onApply}
            />
          </List>
        )}
      </div>

      {scanning && (
        <QrScanner
          onClose={() => setScanning(false)}
          onFound={(link) => {
            setScanning(false);
            const notAgent = () => setProblem('That code is not an agent’s. Ask them for their Anbarr Pay agent code.');
            if (!('to' in link)) return notAgent();
            api.searchDirectory(link.to).then(
              ({ users }) => {
                const match = agents?.find((one) => one.handle === users[0]?.handle);
                if (match) setAgent(match);
                else notAgent();
              },
              (err: Error) => setProblem(err.message),
            );
          }}
        />
      )}
    </Page>
  );
};

/** Money that came in or went out at this person's own desk. */
const atMyDesk = (tx: LedgerTransaction) =>
  (tx.type === 'agent_cash_out' && tx.direction === 'credit') || (tx.type === 'agent_cash_in' && tx.direction === 'debit');

const Desk: React.FC<ScreenProps & { desk: AgentDesk; onFind: () => void; onDetails: () => void }> = ({
  snapshot,
  desk,
  onOpen,
  onBack,
  onDone,
  onSnapshotUpdate,
  onFind,
  onDetails,
}) => {
  const [step, setStep] = useState<'desk' | 'who'>('desk');
  const [customer, setCustomer] = useState<DirectoryUser | null>(null);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const served = snapshot.transactions.filter(atMyDesk).slice(0, 5);
  const newest = served[0];
  const giveNow = newest?.type === 'agent_cash_out' && Date.now() - Date.parse(newest.createdAt) < 10 * 60_000 ? newest : null;

  if (step === 'who' && customer) {
    const first = firstName(customer.name);
    return (
      <PayFlow
        snapshot={snapshot}
        onSnapshotUpdate={onSnapshotUpdate}
        onOpen={onOpen}
        onBack={() => setCustomer(null)}
        onDone={onDone}
        plan={{
          title: 'Put cash in',
          hint: `Count ${first}’s cash first. The same amount goes from your wallet to theirs.`,
          to: { name: customer.name, detail: customer.handle },
          confirm: `Send to ${customer.name}`,
          action: 'transfer',
          target: `agent-in:${customer.handle}`,
          send: ({ amount, scaToken, key }) => api.agentCashIn({ to: customer.handle, amount, scaToken, idempotencyKey: key }),
          done: (amount, { transaction }) => ({
            title: `${formatSLE(amount)} sent to ${first}`,
            detail: `Keep the cash. ${first} sees the same code.`,
            extra: transaction?.receiptToken && <BigCode label="Code" code={transaction.receiptToken} />,
          }),
        }}
      />
    );
  }

  if (step === 'who') {
    return (
      <Page title="Put cash in" onBack={() => setStep('desk')} inner>
        <FindPerson snapshot={snapshot} label="Who gave you the cash?" onFound={setCustomer} />
      </Page>
    );
  }

  return (
    <Page title={desk.shopName} hint={`${desk.address}, ${desk.area}`} onBack={onBack}>
      <div className="space-y-6">
        {giveNow && (
          <BigCode
            label={`${giveNow.counterpartyName} paid you ${formatSLE(giveNow.amount)}. Give the cash if their phone shows this code:`}
            code={giveNow.receiptToken ?? ''}
          />
        )}
        <List>
          <Row
            icon="storefront"
            title={desk.isOpen ? 'You are open' : 'You are closed'}
            detail={desk.isOpen ? 'People can find you' : 'People see that you are closed'}
            end={
              <Switch
                on={desk.isOpen}
                label="Open for customers"
                disabled={switching}
                onChange={() => {
                  setSwitching(true);
                  setError(null);
                  api
                    .updateAgentDesk({ isOpen: !desk.isOpen })
                    .then(({ snapshot: next }) => onSnapshotUpdate(next))
                    .catch((err: Error) => setError(err.message))
                    .finally(() => setSwitching(false));
                }}
              />
            }
          />
        </List>
        {error && <Notice tone="bad">{error}</Notice>}
        <MainButton onClick={() => setStep('who')}>Take cash from a customer</MainButton>
        <QuietButton onClick={() => onOpen('receive')}>Customer wants cash: show my code</QuietButton>

        {served.length > 0 && (
          <List title="Last customers">
            {served.map((tx) => (
              <Row
                key={tx.id}
                icon={tx.type === 'agent_cash_in' ? 'south_west' : 'north_east'}
                title={tx.counterpartyName}
                detail={
                  <>
                    {tx.type === 'agent_cash_in' ? 'Gave you cash' : 'Took cash'} · {formatWhen(tx.createdAt)}
                    <span className="block">Code {tx.receiptToken}</span>
                  </>
                }
                end={<span className="shrink-0 font-display text-[17px] font-semibold text-ink tabular-nums">{formatSLE(tx.amount)}</span>}
                onClick={() => onOpen('receipt', { transaction: tx })}
              />
            ))}
          </List>
        )}
        <List>
          <Row icon="edit" title="Change my shop details" onClick={onDetails} />
          <Row icon="search" title="Find another agent" onClick={onFind} />
        </List>
      </div>
    </Page>
  );
};

const FIELDS: Array<{ name: keyof AgentDetails; label: string; placeholder: string; hint?: string; type?: string; least: number; most: number }> = [
  { name: 'shopName', label: 'Name of your shop', placeholder: 'Kamara Provisions', least: 2, most: 60 },
  { name: 'area', label: 'Town or area', placeholder: 'Lumley, Freetown', least: 2, most: 40 },
  { name: 'address', label: 'Where people find you', placeholder: '12 Regent Road, by the junction', least: 4, most: 120 },
  { name: 'phone', label: 'Phone number', placeholder: '076 123456', hint: 'Customers can see this and call you.', type: 'tel', least: 8, most: 20 },
  { name: 'hours', label: 'When are you open?', placeholder: 'Monday to Saturday, 8am to 7pm', least: 0, most: 60 },
];

const DetailsForm: React.FC<{
  desk: AgentDesk | null;
  snapshot: WorkspaceSnapshot;
  onBack: () => void;
  onOpen: ScreenProps['onOpen'];
  onSnapshotUpdate: ScreenProps['onSnapshotUpdate'];
}> = ({ desk, snapshot, onBack, onOpen, onSnapshotUpdate }) => {
  const changing = desk?.status === 'approved';
  const [form, setForm] = useState<AgentDetails>({
    shopName: desk?.shopName ?? '',
    area: desk?.area ?? '',
    address: desk?.address ?? '',
    phone: showPhone(desk?.phone ?? snapshot.user.phone),
    hours: desk?.hours ?? '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const empty = FIELDS.find(({ name, least }) => form[name].trim().length < least);
  const missing = empty ? `Fill in “${empty.label}”.` : !isCompleteNumber(form.phone) && 'Type the whole phone number.';

  if (!changing && snapshot.user.kycTier !== 'verified') {
    const waiting = snapshot.kycSubmission?.status === 'pending';
    return (
      <Page title="Become an agent" onBack={onBack} inner>
        <div className="space-y-6">
          <p className="text-base text-ink">
            {waiting
              ? 'We are checking your ID. When that is done, you can ask to be an agent here.'
              : 'Agents handle other people’s money, so we need to see your ID first.'}
          </p>
          {!waiting && <MainButton onClick={() => onOpen('account')}>Show my ID</MainButton>}
        </div>
      </Page>
    );
  }

  return (
    <Page
      title={changing ? 'My shop details' : 'Become an agent'}
      hint={changing ? undefined : 'People come to you to put cash in or take it out. We check your shop and call you before you start.'}
      onBack={onBack}
      inner
    >
      <form
        className="space-y-6"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            const { snapshot: next } = changing ? await api.updateAgentDesk(form) : await api.applyAsAgent(form);
            onSnapshotUpdate(next, changing ? 'Your details are saved' : 'We have your details');
            onBack();
          } catch (err) {
            setError(err instanceof Error ? err.message : 'That did not work. Please try again.');
            setBusy(false);
          }
        }}
      >
        {FIELDS.map(({ name, label, placeholder, hint, type, most }) => (
          <Field key={name} id={`agent-${name}`} label={label} hint={hint}>
            <input
              id={`agent-${name}`}
              type={type ?? 'text'}
              maxLength={most}
              value={form[name]}
              onChange={(e) => setForm({ ...form, [name]: e.target.value })}
              placeholder={placeholder}
              className={inputLook}
            />
          </Field>
        ))}
        {error && <Notice tone="bad">{error}</Notice>}
        <MainButton type="submit" missing={missing} busy={busy && 'Sending…'}>
          {changing ? 'Save' : 'Send'}
        </MainButton>
      </form>
    </Page>
  );
};
