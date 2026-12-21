import { languages, t, type Locale, type Key } from './i18n';
import { icon, type Icon } from './icons';

export function get<T extends HTMLElement = HTMLElement>(selector: string) {
  return document.querySelector<T>(selector)!;
}

export function node<T extends keyof HTMLElementTagNameMap>(tag: T, className = '', text?: string) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

export function label(el: HTMLElement, value: string) {
  el.title = value;
  el.setAttribute('aria-label', value);
}

export function button(text: string, action: () => void, glyph?: Icon, style = '') {
  const result = node('button', style);
  if (glyph) result.append(icon(glyph));
  result.append(node('span', '', text));
  result.onclick = action;
  return result;
}

export let locale: Locale = 'en';
export const say = (key: Key, vars?: Record<string, string | number>) => t(locale, key, vars);

export function fileSize(bytes: number) {
  const factor = bytes >= 1e6 ? 1e6 : bytes >= 1000 ? 1000 : 1;
  const unit = factor === 1e6 ? 'MB' : factor === 1000 ? 'KB' : 'B';
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(bytes / factor) + ' ' + unit;
}

function setTheme(light: boolean) {
  document.documentElement.classList.toggle('light', light);
  document.querySelector('meta[name=theme-color]')!.setAttribute('content', light ? '#f6f7fa' : '#000000');
  const theme = get('#theme');
  const mode = light ? 'dark' : 'light';
  theme.replaceChildren(icon(mode));
  label(theme, say(mode));
}

function translate(language: (typeof languages)[number]) {
  locale = language.code;
  document.documentElement.lang = locale;
  document.documentElement.dir = language.rtl ? 'rtl' : 'ltr';
  get('#current-language').textContent = language.native;
  label(get('#language'), say('language') + ' · ' + language.native);
  for (const tag of document.querySelectorAll<HTMLElement>('[data-copy]')) {
    tag.textContent = say(tag.dataset.copy as Key);
  }
  for (const tag of document.querySelectorAll<HTMLElement>('[data-label]')) {
    label(tag, say(tag.dataset.label as Key));
  }
  const [start, accent, end] = say('headline').split(/\{\/?accent\}/);
  get('h1').replaceChildren(start, node('span', '', accent), end);
  get<HTMLInputElement>('#query').placeholder = say('search');
  setTheme(document.documentElement.classList.contains('light'));
  get('#toast').hidden = true;
}

function normalize(text: string) {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f\u064b-\u065f]/g, '')
    .trim();
}

export function initControls(refresh: () => void) {
  const picker = get<HTMLDialogElement>('#picker');
  const search = get<HTMLInputElement>('#query');
  const choices = get('#choices');
  function filter() {
    const query = normalize(search.value);
    const display = new Intl.DisplayNames([locale], { type: 'language' });
    const matches = languages.filter(({ code, native, english }) =>
      [code, native, english, display.of(code) ?? ''].some((name) => normalize(name).includes(query)),
    );
    choices.replaceChildren();
    for (const lang of matches) {
      const pick = button(lang.native, () => {
        picker.close();
        translate(lang);
        refresh();
      });
      pick.lang = lang.code;
      pick.firstElementChild!.setAttribute('dir', 'auto');
      if (lang.code === locale) {
        pick.setAttribute('aria-current', 'true');
        pick.append(icon('tick'));
      }
      choices.append(pick);
    }
    if (!matches.length) choices.append(node('p', '', say('noResults')));
    choices.scrollTop = 0;
  }

  search.oninput = filter;
  picker.onkeydown = (event) => {
    const options = Array.from(choices.querySelectorAll('button'));
    if (event.key === 'Escape') {
      event.preventDefault();
      picker.close();
    } else if (event.key === 'Enter' && document.activeElement === search) {
      options[0]?.click();
    } else if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      const i = options.findIndex((item) => item === document.activeElement);
      const next = i + (event.key === 'ArrowDown' ? 1 : -1);
      if (next === -1) search.focus();
      else (options[next] ?? options.at(-1))?.focus();
    }
  };
  get('#language').onclick = () => {
    search.value = '';
    filter();
    picker.showModal();
    get('#language').setAttribute('aria-expanded', 'true');
  };
  picker.onclose = () => get('#language').setAttribute('aria-expanded', 'false');
  get('#theme').onclick = () => setTheme(!document.documentElement.classList.contains('light'));
  get('#help').onclick = () => get<HTMLDialogElement>('#guide').showModal();
  for (const modal of document.querySelectorAll('dialog')) {
    modal.querySelector<HTMLElement>('[data-close]')!.onclick = () => modal.close();
    modal.addEventListener('click', (event) => {
      if (event.target !== modal) return;
      const { x, y, width, height } = modal.getBoundingClientRect();
      if (event.clientX < x || event.clientX > x + width || event.clientY < y || event.clientY > y + height)
        modal.close();
    });
  }
  translate(languages[0]);
}

let dismiss: number;
export function notify(reason: Key) {
  const toast = get('#toast');
  get('#toast span').textContent = say(reason) + (reason === 'batchLimit' ? ' · ' + say('limits') : '');
  toast.hidden = false;
  get('#toast button').onclick = () => {
    toast.hidden = true;
  };
  window.clearTimeout(dismiss);
  dismiss = window.setTimeout(() => {
    toast.hidden = true;
  }, 6000);
}
