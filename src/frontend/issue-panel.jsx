// Issue panel: shows promises found on this issue and lets a human correct, arm or dismiss them.
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Button, ButtonGroup, DatePicker, EmptyState, ErrorMessage, Inline, Label, Link, Select, Spinner, Stack, Strong, Text, Textfield,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { StateLozenge } from './shared';
import { conditionText } from '../condition';

const TYPES = [
  { label: 'Another issue is done', value: 'issue' },
  { label: 'A version is released', value: 'version' },
  { label: 'A date arrives', value: 'date' },
];

/** Form to correct a detected promise's condition and task before arming it. */
const EditForm = ({ tw, busy, onSave, onCancel }) => {
  const initial = tw.watchVersion ? 'version' : tw.watchDate ? 'date' : 'issue';
  const [type, setType] = useState(initial);
  const [value, setValue] = useState(tw.watchVersion ?? tw.watchDate ?? tw.watchKey ?? '');
  const [task, setTask] = useState(tw.task ?? '');
  const pick = (next) => { setType(next); setValue(''); };
  const save = () => onSave({
    task,
    watchKey: type === 'issue' ? value : undefined,
    version: type === 'version' ? value : undefined,
    date: type === 'date' ? value : undefined,
  });
  return (
    <Stack space="space.100">
      <Label labelFor={`type-${tw.id}`}>Fires when</Label>
      <Select inputId={`type-${tw.id}`} options={TYPES} value={TYPES.find((t) => t.value === type)} onChange={(o) => o && pick(o.value)} />
      {type === 'date' ? (
        <>
          <Label labelFor={`date-${tw.id}`}>Date</Label>
          <DatePicker id={`date-${tw.id}`} value={value} onChange={setValue} />
        </>
      ) : (
        <>
          <Label labelFor={`value-${tw.id}`}>{type === 'issue' ? 'Issue key' : 'Version name'}</Label>
          <Textfield id={`value-${tw.id}`} value={value} placeholder={type === 'issue' ? 'PAY-12' : '2.4'} onChange={(e) => setValue(e.target.value)} />
        </>
      )}
      <Label labelFor={`task-${tw.id}`}>Follow-up ticket</Label>
      <Textfield id={`task-${tw.id}`} value={task} onChange={(e) => setTask(e.target.value)} />
      <ButtonGroup>
        <Button appearance="primary" isDisabled={busy} onClick={save}>Save</Button>
        <Button appearance="subtle" isDisabled={busy} onClick={onCancel}>Cancel</Button>
      </ButtonGroup>
    </Stack>
  );
};

const Tripwire = ({ tw, onChange }) => {
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState(null);
  const act = async (action, fields = {}) => {
    setBusy(true);
    setError(null);
    try {
      onChange(await invoke(action, { id: tw.id, ...fields }));
      setEditing(false);
    } catch (err) {
      setError(err.message.replace(/^There was an error invoking the function - /, ''));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Box padding="space.150" backgroundColor="color.background.neutral.subtle" xcss={{ borderRadius: 'border.radius', borderWidth: 'border.width', borderStyle: 'solid', borderColor: 'color.border' }}>
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center">
          <StateLozenge state={tw.state} />
          <Text>Fires when <Strong>{conditionText(tw)}</Strong></Text>
        </Inline>
        <Text><Strong>Promise:</Strong> "{tw.quote}"</Text>
        {editing ? (
          <EditForm tw={tw} busy={busy} onSave={(fields) => act('update', fields)} onCancel={() => { setEditing(false); setError(null); }} />
        ) : (
          <>
            {tw.task && <Text><Strong>Follow-up ticket:</Strong> {tw.task}</Text>}
            {tw.state === 'FIRED' && <Text>Follow-up created: <Link href={`/browse/${tw.firedIssueKey}`}>{tw.firedIssueKey}</Link></Text>}
            {tw.state === 'DETECTED' && (
              <ButtonGroup>
                <Button appearance="primary" isDisabled={busy} onClick={() => act('arm')}>Arm</Button>
                <Button appearance="default" isDisabled={busy} onClick={() => setEditing(true)}>Edit</Button>
                <Button appearance="subtle" isDisabled={busy} onClick={() => act('dismiss')}>Dismiss</Button>
              </ButtonGroup>
            )}
            {tw.state === 'ARMED' && <Button appearance="subtle" isDisabled={busy} onClick={() => act('dismiss')}>Disarm</Button>}
          </>
        )}
        {error && <ErrorMessage>{error}</ErrorMessage>}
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
