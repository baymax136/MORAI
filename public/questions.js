import { localizeError } from './error-text.js';
import { element } from './message.js';

export function numberedOption(text) {
  const match = /^\s*(\d{1,3})(?:\.(?!\d)|[、．)）])\s*(\S[\s\S]*)$/u.exec(text);
  if (match) return { number: match[1], title: match[2] };
}

export function optionNumber(number) {
  const badge = element('span', number, 'request-option-number');
  badge.setAttribute('aria-hidden', 'true');
  return badge;
}

function questionField(question, index) {
  const field = element('fieldset');
  field.append(element('legend', question.title));
  const choices = [];
  let input;
  const summary = element('button', '', 'question-summary');
  summary.type = 'button';
  summary.hidden = true;
  const selected = element('span');
  summary.append(selected, element('span', '修改'));
  summary.addEventListener('click', () => {
    summary.hidden = true;
    field.hidden = false;
    choices.find(radio => radio.checked)?.focus();
  });
  const options = element('div', '', 'question-options');
  for (const [optionIndex, option] of question.options.entries()) {
    const row = element('label', '', 'request-option question-option');
    const radio = element('input');
    radio.type = 'radio';
    radio.name = 'choice-' + index;
    radio.value = option.label;
    const { number, title } = numberedOption(option.label) ?? { number: String(optionIndex + 1), title: option.label };
    radio.addEventListener('click', () => {
      if (!radio.checked) return;
      if (input) input.value = '';
      selected.textContent = question.secret ? '已选择' : title;
      summary.setAttribute('aria-label', `修改第 ${index + 1} 题，${selected.textContent}`);
      field.hidden = true;
      summary.hidden = false;
      summary.focus({ preventScroll: true });
    });
    const copy = element('span', '', 'request-option-copy');
    copy.append(element('span', title, 'request-option-title'));
    if (option.description) copy.append(element('small', option.description, 'request-option-description'));
    row.append(optionNumber(number), copy, radio);
    options.append(row);
    choices.push(radio);
  }
  if (choices.length) field.append(options);
  if (question.custom) {
    input = element('input', '', 'question-text');
    input.type = question.secret ? 'password' : 'text';
    input.maxLength = 6000;
    input.placeholder = choices.length ? '或填写其他答案' : '填写答案';
    input.setAttribute('aria-label', question.title + '（自填答案）');
    input.autocomplete = 'off';
    input.addEventListener('input', () => { for (const radio of choices) radio.checked = false; });
    field.append(input);
  }
  return { field, summary, value: () => choices.find(r => r.checked)?.value || input?.value.trim() || '' };
}

function questionForm(group, submit, updateVisibility) {
  const form = element('form', '', 'question-form');
  const controls = group.questions.map(questionField);
  const button = element('button', '提交答案', 'action-button primary');
  button.type = 'submit';
  const feedback = element('p', '', 'question-feedback');
  feedback.setAttribute('role', 'status');
  feedback.hidden = true;
  let sending = false;
  function update() {
    button.disabled = sending || controls.some(control => !control.value());
    for (const control of controls) {
      control.field.disabled = sending;
      control.summary.disabled = sending;
    }
  }
  form.append(...controls.flatMap(c => [c.field, c.summary]), feedback, button);
  form.addEventListener('input', update);
  form.addEventListener('change', update);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled) return;
    const answers = Object.fromEntries(group.questions.map((q, i) => [q.id, controls[i].value()]));
    sending = true;
    update();
    feedback.hidden = true;
    try {
      await submit(group.key, answers);
      form.hidden = true;
      updateVisibility();
    } catch (error) {
      sending = false;
      feedback.textContent = localizeError(error, '提交回答失败，请重试。');
      feedback.hidden = false;
      update();
    }
  });
  update();
  return form;
}

export function installQuestions(container, submit) {
  const forms = new Map();
  function updateVisibility() {
    container.hidden = ![...forms.values()].some(form => !form.hidden);
  }
  return (threadId, groups) => {
    const current = new Set();
    for (const group of groups) {
      const key = JSON.stringify([threadId, group.key, group.questions]);
      current.add(key);
      if (forms.has(key)) continue;
      const form = questionForm(group, (key, answers) => submit(threadId, key, answers), updateVisibility);
      forms.set(key, form);
      container.append(form);
    }
    for (const [key, form] of forms) {
      if (current.has(key)) continue;
      form.remove();
      forms.delete(key);
    }
    updateVisibility();
  };
}
