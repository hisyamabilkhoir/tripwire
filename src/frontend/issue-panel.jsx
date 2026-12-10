// Issue panel: shows promises found on this issue and lets a human Arm or dismiss them.
import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Box, Button, ButtonGroup, EmptyState, Inline, Link, Spinner, Stack, Strong, Text } from '@forge/react';
import { invoke } from '@forge/bridge';
import { StateLozenge } from './shared';
import { conditionText } from '../condition';

const Tripwire = ({ tw, onChange }) => {
  const [busy, setBusy] = useState(false);
  const act = async (action) => {
    setBusy(true);
    try { onChange(await invoke(action, { id: tw.id })); } finally { setBusy(false); }
  };
  return (
    <Box padding="space.150" backgroundColor="color.background.neutral.subtle" xcss={{ borderRadius: 'border.radius', borderWidth: 'border.width', borderStyle: 'solid', borderColor: 'color.border' }}>
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center">
          <StateLozenge state={tw.state} />
          <Text>Fires when <Strong>{conditionText(tw)}</Strong></Text>
        </Inline>
        <Text><Strong>Promise:</Strong> "{tw.quote}"</Text>
        {tw.task && <Text><Strong>Follow-up ticket:</Strong> {tw.task}</Text>}
        {tw.state === 'FIRED' && <Text>Follow-up created: <Link href={`/browse/${tw.firedIssueKey}`}>{tw.firedIssueKey}</Link></Text>}
        {tw.state === 'DETECTED' && (
          <ButtonGroup>
            <Button appearance="primary" isDisabled={busy} onClick={() => act('arm')}>Arm</Button>
            <Button appearance="subtle" isDisabled={busy} onClick={() => act('dismiss')}>Dismiss</Button>
          </ButtonGroup>
        )}
        {tw.state === 'ARMED' && <Button appearance="subtle" isDisabled={busy} onClick={() => act('dismiss')}>Disarm</Button>}
      </Stack>
    </Box>
  );
};

const App = () => {
  const [list, setList] = useState(null);
  const load = () => invoke('listForIssue').then(setList);
  useEffect(() => { load(); }, []);

  if (!list) return <Spinner />;
  const shown = list.filter((tw) => tw.state !== 'DISMISSED');
  if (!shown.length) {
    return <EmptyState header="No tripwires here" description='Write a comment like "remove the flag once PAY-12 is done" and Tripwire will offer to arm it.' />;
  }
  return (
    <Stack space="space.150">
      {shown.map((tw) => (
        <Tripwire key={tw.id} tw={tw} onChange={(next) => setList(list.map((x) => (x.id === next.id ? next : x)))} />
      ))}
      <Button appearance="subtle" onClick={load}>Refresh</Button>
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
