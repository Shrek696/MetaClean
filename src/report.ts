import type { Finding, Kind, Scan } from './engine';
import type { Item } from './files';
import { icon, type Icon } from './icons';
import { button, get, label, locale, node, say } from './view';

const order: Kind[] = [
  'gps',
  'camera',
  'serial',
  'date',
  'time',
  'author',
  'software',
  'comment',
  'thumbnail',
  'exif',
  'iptc',
  'xmp',
  'other',
];

function displayValue(entry: Finding) {
  const { kind, value } = entry;
  if (!value) return say('present');
  if (kind === 'date' && /^\d{4}-\d\d-\d\d$/.test(value)) {
    const date = new Date(value + 'T00:00:00Z');
    if (Number.isFinite(date.getTime())) {
      return new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(date);
    }
  }
  if (kind === 'time' && /^\d\d:\d\d:00$/.test(value)) return value.slice(0, 5);
  return value;
}

function entries(info: Scan) {
  return info.findings
    .filter((f) => !(f.kind === 'exif' && f.value === 'Orientation ' + info.orientation))
    .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
}

function row(kind: Icon, title: string) {
  const result = node('div', 'row');
  result.append(icon(kind), node('strong', '', title));
  return result;
}

function field(entry: Finding, removed: boolean) {
  const line = row(entry.kind, say(entry.kind));
  if (removed) {
    const status = node('span', 'removed', say('removed'));
    status.append(icon('tick'));
    line.append(status);
  } else if (
    entry.value &&
    (entry.kind === 'gps' ||
      /gps|latitude|longitude|geo:|[+-]?\d{1,2}\.\d{3,}\s*[, ]\s*[+-]?\d{1,3}\.\d{3,}/i.test(entry.value))
  ) {
    const toggle = node('button', 'gps');
    const update = (show: boolean) => {
      label(toggle, say(show ? 'hideGps' : 'showGps'));
      toggle.setAttribute('aria-pressed', String(show));
      toggle.replaceChildren(
        node('bdi', '', show ? entry.value : say('hidden')),
        icon(show ? 'eye' : 'hidden'),
      );
      toggle.onclick = () => update(!show);
    };
    update(false);
    line.append(toggle);
  } else {
    const value = displayValue(entry);
    const data = node('bdi', 'value', value);
    data.title = value;
    line.append(data);
  }
  return line;
}

function note(after: Scan) {
  const tags = [];
  if (after.orientation !== 1) tags.push(say('orientation') + ' (EXIF ' + after.orientation + ')');
  if (after.colorProfile) tags.push(say('colorProfile'));
  return tags.join(' · ');
}

function state(glyph: Icon, title: string, detail = '', style = '') {
  const area = node('div', 'state ' + style);
  area.append(icon(glyph), node('strong', '', title));
  if (detail) area.append(node('p', '', detail));
  return area;
}

function summary(cleaned: boolean, n: number) {
  const block = node('div', 'summary ' + (cleaned ? 'success' : 'warning'));
  const marker = node('div', 'marker');
  marker.append(icon(cleaned ? 'shield' : 'alert'));
  const copy = node('div');
  copy.append(
    node('h3', '', cleaned ? say('verified') : say('found', { n })),
    node('p', '', say(cleaned ? 'verifiedHint' : 'warning')),
  );
  block.append(marker, copy);
  return block;
}

export function showReport(
  item: Item | undefined,
  showBefore: boolean,
  changeView: (before: boolean) => void,
) {
  const report = get('#report');
  report.replaceChildren();
  if (!item) {
    report.append(state('scan', say('empty'), say('emptyHint')));
  } else if (item.error) {
    report.append(
      state('alert', say(item.error), say(item.error === 'unverified' ? 'original' : 'limits'), 'warning'),
    );
  } else if (item.busy || !item.before) {
    report.append(state('spin', say(item.busy ?? 'scanning')));
  } else {
    const original = entries(item.before);
    const after = item.after;
    const retained = note(after ?? item.before);
    if (!original.length && !after) {
      report.append(
        state(
          'shield',
          say('noMetadata'),
          retained ? say('retained') + ' · ' + retained : say('noMetadataHint'),
          'success',
        ),
      );
      return;
    }
    report.append(summary(!!after, original.length));
    if (after) {
      const tabs = node('div', 'comparison');
      const options = [say('before') + ' · ' + original.length, say('after') + ' · ' + entries(after).length];
      options.forEach((text, i) => {
        const tab = button(text, () => changeView(i === 0));
        tab.setAttribute('aria-pressed', String((i === 0) === showBefore));
        tabs.append(tab);
      });
      report.append(tabs);
    }
    const list = node('div', 'rows scrollable');
    const showRemoved = !!after && !showBefore;
    if (retained && showRemoved) {
      const msg = node('div', 'retained');
      msg.append(icon('info'), node('span', '', say('retained') + ' · ' + retained));
      list.append(msg);
    }
    for (const entry of original) list.append(field(entry, showRemoved));
    if (!original.length) list.append(node('p', 'no-fields', say('noMetadataHint')));
    report.append(list);
  }
}
