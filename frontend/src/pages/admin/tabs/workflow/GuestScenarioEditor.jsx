import { useState } from 'react';
import { useRobotControlText } from '../../../../context/RobotControlLanguage';
import { WorkflowBuilderModal } from './WorkflowBuilderModal';
import { serializeGuestScenario } from './simulatorGuestJourneys';

const inputClass = 'w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm';
const actorLabels = { guest: 'Guest', robot: 'Robot', staff: 'Staff', system: 'System' };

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
      steps: Object.fromEntries(next.steps.map(({ step_id: id }) => [
        id, previous.steps[id] || { text: { en: '', vi: '' }, choices: {} },
      ])),
    }));
  };

  const changeLine = (id, value, optionId) => {
    setCopy((previous) => {
      const step = previous.steps[id];
      const edited = optionId
        ? { ...step, choices: { ...step.choices, [optionId]: { ...step.choices[optionId], [locale]: value } } }
        : { ...step, text: { ...step.text, [locale]: value } };
      return { ...previous, steps: { ...previous.steps, [id]: edited } };
    });
  };

  const displayWorkflow = {
    ...workflow,
    name: copy.name[locale],
    steps: workflow.steps.map((step) => {
      const content = copy.steps[step.step_id];
      return {
        ...step, title: content.text[locale] || rc('New scenario step'),
        params: {
          ...step.params,
          ...(step.params.options && { options: step.params.options.map((option) => ({
            ...option, label: content.choices[option.id][locale],
          })) }),
        },
      };
    }),
  };

  async function save() {
    const complete = ({ en, vi }) => en.trim() && vi.trim();
    if (!workflow.steps.length || !complete(copy.name) || workflow.steps.some(({ step_id: id }) =>
      !complete(copy.steps[id].text) || Object.values(copy.steps[id].choices).some((label) => !complete(label)))) {
      setError('Enter the scenario name, steps and option labels in both languages.');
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
      renderStep: ({ step_id: id, params }) => (
        <div className="space-y-3 rounded-xl border border-[#BFBFBD] bg-[#FAF8F5] p-3">
          <label className="block space-y-1 text-xs font-semibold">
            <span>{rc(actorLabels[params.guest_scene?.actor] || 'System')}</span>
            <textarea className={inputClass} rows={4} maxLength={2000} value={copy.steps[id].text[locale]}
              onChange={(event) => changeLine(id, event.target.value)} />
          </label>
          {Object.entries(copy.steps[id].choices).map(([optionId, label], index) => (
            <label key={optionId} className="block space-y-1 text-xs font-semibold">
              <span>{rc('Option')} {index + 1}</span>
              <input className={inputClass} maxLength={2000} value={label[locale]}
                onChange={(event) => changeLine(id, event.target.value, optionId)} />
            </label>
          ))}
        </div>
      ),
    }}
  />;
}
