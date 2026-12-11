// Global page: every tripwire on the site the current user can see.
import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Box, DynamicTable, EmptyState, Heading, Label, Link, Select, Spinner, Stack, Text } from '@forge/react';
import { invoke } from '@forge/bridge';
import { StateLozenge } from './shared';
import { conditionText } from '../condition';

const head = { cells: [
  { key: 'state', content: 'State' },
  { key: 'promise', content: 'Promise' },
  { key: 'source', content: 'Written on' },
  { key: 'watch', content: 'Fires when' },
  { key: 'followup', content: 'Follow-up' },
] };

/** States the filter offers; "ALL" means every state the page lists (dismissed ones are left out by the backend). */
const STATES = ['ALL', 'ARMED', 'DETECTED', 'FIRED'];
const stateLabel = (s) => (s === 'ALL' ? 'All' : s[0] + s.slice(1).toLowerCase());

const App = () => {
  const [list, setList] = useState(null);
  const [state, setState] = useState('ALL');
  useEffect(() => { invoke('listAll').then(setList); }, []);

  if (!list) return <Spinner />;
  // Each option shows how many tripwires it holds, e.g. "Armed (3)".
  const count = (s) => (s === 'ALL' ? list.length : list.filter((tw) => tw.state === s).length);
  const options = STATES.map((s) => ({ label: `${stateLabel(s)} (${count(s)})`, value: s }));
  const shown = state === 'ALL' ? list : list.filter((tw) => tw.state === state);
  const rows = shown.map((tw) => ({
    key: tw.id,
    cells: [
      { key: 'state', content: <StateLozenge state={tw.state} /> },
      { key: 'promise', content: <Text>{tw.quote}</Text> },
      { key: 'source', content: <Link href={`/browse/${tw.sourceKey}`}>{tw.sourceKey}</Link> },
      { key: 'watch', content: tw.watchKey ? <Link href={`/browse/${tw.watchKey}`}>{conditionText(tw)}</Link> : <Text>{conditionText(tw)}</Text> },
      { key: 'followup', content: tw.firedIssueKey ? <Link href={`/browse/${tw.firedIssueKey}`}>{tw.firedIssueKey}</Link> : <Text>—</Text> },
    ],
  }));

  return (
    <Stack space="space.200">
      <Heading as="h2">Tripwires</Heading>
      <Text>Conditional promises from Jira comments. Armed tripwires fire when their issue is done, their version is released, or their date arrives.</Text>
      <Box xcss={{ maxWidth: '240px' }}>
        <Label labelFor="state-filter">State</Label>
        <Select
          inputId="state-filter"
          options={options}
          value={options.find((o) => o.value === state)}
          onChange={(o) => o && setState(o.value)}
        />
      </Box>
      {rows.length
        ? <DynamicTable head={head} rows={rows} rowsPerPage={20} />
        : <EmptyState header={list.length ? `No ${stateLabel(state).toLowerCase()} tripwires` : 'No tripwires yet'} />}
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
