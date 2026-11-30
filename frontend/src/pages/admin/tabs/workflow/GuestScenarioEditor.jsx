import { useState } from 'react';
import { formatRobotControlText, useRobotControlText } from '../../../../context/RobotControlLanguage';
import { explicitLinks, removeStep } from '../../../../utils/workflowGraph';
import { FLOW_END } from '../../../../utils/workflowFlow';
import { WorkflowBuilderModal } from './WorkflowBuilderModal';
import { FlowTargetSelect } from './WorkflowStepBlock';
import { serializeGuestScenario } from './simulatorGuestJourneys';
import { GUEST_ACTIONS, GUEST_ROLES, guestStepSettings } from './guestScenarioSteps';

const inputClass = 'w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm';
const destinations = {
  spa: 'Spa', infinity_pool: 'Infinity pool', restaurant: 'Restaurant', gym: 'Gym',
  front_desk: 'Front Desk', parking_car: 'Car park', gift_shop: 'Gift shop',
};
const bilingual = (label) => ({ en: label, vi: formatRobotControlText('VI', label) });
const createOption = () => ({ id: `option-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, next_step_id: FLOW_END });

export function GuestScenarioEditor({ scenario, initialCopy, language, onSave, onClose }) {
  const rc = useRobotControlText();
  const [workflow, setWorkflow] = useState(scenario);
  const [copy, setCopy] = useState(initialCopy);
  const [locale, setLocale] = useState(language === 'VI' ? 'vi' : 'en');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  const changeGraph = (next) => {
    setWorkflow(next);
    setCopy((previous) => ({
      ...previous,
      steps: Object.fromEntries(next.steps.map(({ step_id: id, params }) => {
        const existing = previous.steps[id];
        return [id, {
          title: existing?.title || bilingual('New scenario step'),
          text: existing?.text || { en: '', vi: '' },
          choices: Object.fromEntries((params.options || []).map((option, index) => [
            option.id, existing?.choices[option.id] || { en: `Option ${index + 1}`, vi: `Lựa chọn ${index + 1}` },
          ])),
        }];
      })),
    }));
  };

  const changeLine = (id, field, value, optionId) => {
    setCopy((previous) => {
      const step = previous.steps[id];
      const edited = optionId
        ? { ...step, choices: { ...step.choices, [optionId]: { ...step.choices[optionId], [locale]: value } } }
        : { ...step, [field]: { ...step[field], [locale]: value } };
      return { ...previous, steps: { ...previous.steps, [id]: edited } };
    });
  };

  const displayWorkflow = {
    ...workflow,
    name: copy.name[locale],
    steps: workflow.steps.map((step) => {
      const content = copy.steps[step.step_id];
      return {
        ...step, title: content.title[locale] || rc('New scenario step'),
        params: {
          ...step.params,
          ...(step.params.options && { options: step.params.options.map((option) => ({
            ...option, label: content.choices[option.id]?.[locale] ?? '',
          })) }),
        },
      };
    }),
  };

  const patchStep = (id, update) => changeGraph({
    ...displayWorkflow, steps: displayWorkflow.steps.map((step) => step.step_id === id ? update(step) : step),
  });

  const setParam = (index, key, value) => patchStep(displayWorkflow.steps[index].step_id,
    (step) => ({ ...step, params: { ...step.params, [key]: value } }));

  const setStepSettings = (id, key, value) => patchStep(id, (step) => {
    const current = step.params.guest_settings || guestStepSettings(step.params.guest_scene);
    let settings = { ...current, [key]: value };
    let options = step.params.options || [];
    if (key === 'action' && value !== current.action) {
      settings = { ...guestStepSettings(), action: value, actor: value === 'greet' ? 'robot' : current.actor };
      options = value === 'choice' ? [createOption(), createOption()] : [];
    }
    return { ...step, type: GUEST_ACTIONS[settings.action].type, params: { ...step.params, guest_settings: settings, options } };
  });

  const moveStep = (index, offset) => {
    const next = explicitLinks(displayWorkflow);
    const [step] = next.steps.splice(index, 1);
    next.steps.splice(index + offset, 0, step);
    changeGraph(next);
  };

  async function save() {
    const complete = ({ en, vi }) => en.trim() && vi.trim();
    if (!workflow.steps.length || !complete(copy.name) || workflow.steps.some(({ step_id: id }) =>
      !complete(copy.steps[id].title) || !complete(copy.steps[id].text) || Object.values(copy.steps[id].choices).some((label) => !complete(label)))) {
      setError('Enter the scenario name, steps and option labels in both languages.');
      return;
    }
    if (workflow.steps.some(({ params }) => (params.guest_settings?.action === 'room' && !/^[0-9]{1,5}$/.test(params.guest_settings.room))
      || (params.guest_settings?.action === 'ticket' && !params.guest_settings.ticket.trim()))) {
      setError('Enter a valid demo room number or ticket code.');
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await onSave(scenario.id, serializeGuestScenario(displayWorkflow, copy));
    } catch {
      setError('Could not save. Try again.');
    } finally {
      setSaving(false);
    }
  }

  const languagePicker = (
    <label className="flex items-center gap-2 text-xs font-semibold">
      {rc('Content language')}
      <select value={locale} onChange={(event) => setLocale(event.target.value)} className="rounded-lg border border-stone-300 bg-white px-2 py-1.5">
        <option value="en">English</option>
        <option value="vi">Tiếng Việt</option>
      </select>
    </label>
  );
  const metadata = (
    <label className="block max-w-xl space-y-1 text-xs font-semibold">
      <span>{rc('Scenario name')}</span>
      <input className={inputClass} maxLength={150} value={copy.name[locale]} onChange={(event) => {
        const value = event.target.value;
        setCopy((previous) => ({ ...previous, name: { ...previous.name, [locale]: value } }));
      }} />
    </label>
  );

  return <WorkflowBuilderModal isOpen workflow={displayWorkflow} isLoading={saving} onClose={onClose} onSave={save}
    onWorkflowChange={changeGraph}
    guestEditor={{
      languagePicker, metadata, error: error && rc(error),
      onParamChange: setParam,
      moveStep,
      removeStep: (index) => changeGraph(removeStep(displayWorkflow, displayWorkflow.steps[index].step_id)),
      renderStep: (step, targets) => <GuestStepFields step={step} targets={targets} copy={copy.steps[step.step_id]} locale={locale}
        onText={(field, value, optionId) => changeLine(step.step_id, field, value, optionId)}
        onSetting={(key, value) => setStepSettings(step.step_id, key, value)}
        onParam={(key, value) => patchStep(step.step_id, (item) => ({ ...item, params: { ...item.params, [key]: value } }))} />,
    }}
  />;
}

function GuestStepFields({ step, targets, copy, locale, onText, onSetting, onParam }) {
  const rc = useRobotControlText();
  const { params } = step;
  const settings = params.guest_settings || guestStepSettings();
  const setOptions = (options) => onParam('options', options);
  const updateLink = (id, link) => setOptions(params.options.map((option) =>
    option.id === id ? { ...option, next_step_id: link } : option));

  return (
    <div className="space-y-3 text-xs">
      <label className="block space-y-1 font-semibold">
        <span>{rc('Step title')}</span>
        <input className={inputClass} maxLength={150} value={copy.title[locale]} onChange={(event) => onText('title', event.target.value)} />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="block space-y-1 font-semibold">
          <span>{rc('Step action')}</span>
          <select className={inputClass} value={settings.action} onChange={(event) => onSetting('action', event.target.value)}>
            {Object.entries(GUEST_ACTIONS).map(([id, { label }]) => <option key={id} value={id}>{rc(label)}</option>)}
          </select>
        </label>
        <label className="block space-y-1 font-semibold">
          <span>{rc('Speaker')}</span>
          <select className={inputClass} value={settings.actor} onChange={(event) => onSetting('actor', event.target.value)}>
            {Object.entries(GUEST_ROLES).map(([id, label]) => <option key={id} value={id}>{rc(label)}</option>)}
          </select>
        </label>
      </div>
      <label className="block space-y-1 font-semibold">
        <span>{rc(settings.action === 'choice' ? 'Prompt' : 'Step content')}</span>
        <textarea className={inputClass} rows={3} maxLength={2000} value={copy.text[locale]} onChange={(event) => onText('text', event.target.value)} />
      </label>
      {settings.action === 'room' && <label className="block space-y-1 font-semibold">
        <span>{rc('Demo room number')}</span>
        <input className={inputClass} inputMode="numeric" maxLength={5} value={settings.room}
          onChange={(event) => onSetting('room', event.target.value.replace(/\D/g, ''))} />
      </label>}
      {settings.action === 'pin' && <label className="block space-y-1 font-semibold">
        <span>{rc('Demo PIN result')}</span>
        <select className={inputClass} value={settings.pin} onChange={(event) => onSetting('pin', event.target.value)}>
          <option value="correct">{rc('PIN accepted')}</option>
          <option value="wrong">{rc('PIN rejected')}</option>
        </select>
      </label>}
      {settings.action === 'directions' && <label className="block space-y-1 font-semibold">
        <span>{rc('QR destination')}</span>
        <select className={inputClass} value={settings.destination} onChange={(event) => onSetting('destination', event.target.value)}>
          {Object.entries(destinations).map(([id, label]) => <option key={id} value={id}>{rc(label)}</option>)}
        </select>
      </label>}
      {settings.action === 'ticket' && <label className="block space-y-1 font-semibold">
        <span>{rc('Demo ticket code')}</span>
        <input className={inputClass} maxLength={50} value={settings.ticket} onChange={(event) => onSetting('ticket', event.target.value)} />
      </label>}
      {settings.action === 'choice' && <div className="space-y-2">
        {params.options.map((option, index) => (
          <div key={option.id} className="space-y-2 rounded-lg border border-stone-200 bg-stone-50 p-2">
            <label className="block space-y-1 font-semibold">
              <span>{rc('Option')} {index + 1}</span>
              <input className={inputClass} maxLength={2000} value={copy.choices[option.id][locale]}
                onChange={(event) => onText('choices', event.target.value, option.id)} />
            </label>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex flex-wrap items-center gap-2">
                {rc('Go to step')}
                <FlowTargetSelect value={option.next_step_id} onChange={(link) => updateLink(option.id, link)}
                  targets={targets} sequentialLabel={rc('Next step in order')} />
              </label>
              <button type="button" disabled={params.options.length <= 1}
                className="text-rose-700 disabled:opacity-40" onClick={() => setOptions(params.options.filter((item) => item.id !== option.id))}>
                {rc('Remove option')}
              </button>
            </div>
          </div>
        ))}
        <button type="button" disabled={params.options.length >= 20} className="rounded-md border border-stone-300 px-2 py-1.5 font-semibold disabled:opacity-40"
          onClick={() => setOptions([...params.options, createOption()])}>{rc('Add option')}</button>
        <label className="block space-y-1 font-semibold">
          <span>{rc('Timeout in seconds (0 waits for the guest)')}</span>
          <input className={inputClass} type="number" min="0" max="300" step="1" value={settings.timeout_sec}
            onChange={(event) => onSetting('timeout_sec', Math.max(0, Math.min(300, Math.trunc(Number(event.target.value) || 0))))} />
        </label>
        {[
          ['timeout_next_step_id', 'On timeout'],
          ['cancel_next_step_id', 'When the guest cancels'],
        ].map(([key, label]) => (
          <label key={key} className="flex flex-wrap items-center gap-2">
            {rc(label)} <FlowTargetSelect value={params[key] ?? FLOW_END} onChange={(value) => onParam(key, value)}
              targets={targets} sequentialLabel={rc('Next step in order')} />
          </label>
        ))}
      </div>}
    </div>
  );
}
