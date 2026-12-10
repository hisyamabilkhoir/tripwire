// Global page: every tripwire on the site the current user can see.
import React, { useEffect, useState } from 'react';
import ForgeReconciler, { DynamicTable, EmptyState, Heading, Link, Spinner, Stack, Text } from '@forge/react';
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

const App = () => {
  const [list, setList] = useState(null);
  useEffect(() => { invoke('listAll').then(setList); }, []);

  if (!list) return <Spinner />;
  const rows = list.map((tw) => ({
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
      {rows.length ? <DynamicTable head={head} rows={rows} /> : <EmptyState header="No tripwires yet" />}
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
