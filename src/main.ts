import '@fontsource-variable/figtree';
import '@fontsource-variable/montserrat';
import './styles.css';
import { download, makeZip, maxBatch, maxFiles, outputName, safeName, validate, type Item } from './files';
import { icon, mountIcons } from './icons';
import { ImageQueue } from './queue';
import { showReport } from './report';
import { button, fileSize, get, initControls, label, node, notify, say } from './view';

const items: Item[] = [];
let current = 0;
let showBefore = false;
let photoSource: File | undefined;
let zip: AbortController | undefined;
const input = get<HTMLInputElement>('#input');
const photo = get<HTMLImageElement>('#photo');
const remove = get<HTMLButtonElement>('#remove');
const filesDialog = get<HTMLDialogElement>('#files');
const queue = new ImageQueue((item) => {
  const active = items[current] === item;
  if (active) {
    get('#announcement').textContent = item.error
      ? say(item.error)
      : item.copy
        ? say('verified')
        : say('found', { n: item.before!.findings.length });
  }
  refresh(active);
});

function releasePhoto() {
  if (photoSource) URL.revokeObjectURL(photo.src);
  photo.removeAttribute('src');
  photoSource = undefined;
  photo.hidden = true;
}

function preview(item?: Item) {
  const source = item?.before ? item.file : undefined;
  if (source !== photoSource) {
    releasePhoto();
    if (source && item?.before) {
      photo.src = URL.createObjectURL(source.slice(0, source.size, 'image/' + item.before.format));
      photo.hidden = false;
      photoSource = source;
    }
  }
  get('#drop').hidden = !!item;
  get('.preview').hidden = !item;
  get('#file-info').hidden = !item;
  get('#filename').textContent = item ? safeName(item.file.name) : '';
  get('#filename').title = get('#filename').textContent;
  get('#filesize').textContent = '';
  if (item) {
    const format = item.before?.format.toUpperCase().replace('JPEG', 'JPG');
    get('#filesize').textContent = (format ? format + ' • ' : '') + fileSize(item.file.size);
    get('#placeholder').replaceChildren(icon(item.error ? 'alert' : 'spin'));
    get('#placeholder').hidden = !!source;
  }
  get('#batch').hidden = items.length < 2;
  get('#position').textContent = current + 1 + ' / ' + items.length;
  label(get('#queue'), say('yourImage') + ' · ' + get('#position').textContent);
}

function renderList() {
  const list = get('#file-list');
  const rows = items.map((item, index) => {
    const status = item.error || item.busy || (item.copy ? 'verified' : undefined);
    const name = safeName(item.file.name);
    const row = button(
      name,
      () => {
        filesDialog.close();
        select(index);
      },
      item.error ? 'alert' : item.busy ? 'spin' : item.copy ? 'check' : 'image',
    );
    row.title = name;
    row.querySelector('span')!.dir = 'auto';
    row.setAttribute('aria-current', String(index === current));
    row.append(
      node(
        'small',
        item.error ? 'warning' : item.copy ? 'success' : '',
        status ? say(status) : fileSize(item.file.size),
      ),
    );
    return row;
  });
  const focus = Array.from(list.children).indexOf(document.activeElement!);
  list.replaceChildren(...rows);
  rows[focus]?.focus({ preventScroll: true });
}

function footer(item: Item | undefined, count: number) {
  const area = get('#result-footer');
  const multi = items.length > 1;
  const canZip = multi && count > 0 && !items.some((i) => i.busy || (i.before && !i.copy && !i.error));
  area.replaceChildren();
  if (item?.copy || canZip) {
    area.className = 'downloads';
    if (item?.copy) {
      area.append(
        button(
          say('download'),
          () => download(item.copy!, outputName(item)),
          'download',
          canZip ? 'secondary' : 'primary',
        ),
      );
    }
    if (canZip) {
      const archive = button(
        zip ? say('packaging') : say('zip') + (count < items.length ? ' (' + count + ')' : ''),
        saveZip,
        zip ? 'spin' : 'zip',
        'primary',
      );
      archive.disabled = !!zip;
      area.append(archive);
    }
  } else {
    area.className = 'original';
    area.append(icon('info'), node('span', '', say('original')));
  }
}

function refresh(renderReport = true) {
  const item = items[current];
  const busy = items.some((i) => i.busy);
  const count = items.filter((i) => i.copy).length;
  const pending = items.filter((i) => i.before && !i.copy);
  const retry = !busy && pending.some((i) => i.error);
  get<HTMLButtonElement>('#clear').disabled = !item;
  remove.disabled = busy || !pending.length;
  const action = retry
    ? 'retry'
    : busy && items.some((i) => i.busy === 'cleaning')
      ? 'cleaning'
      : items.length > 1
        ? 'removeAll'
        : 'remove';
  get('#remove span').textContent = say(action);
  remove.classList.toggle('finished', count > 0 && !pending.length);
  get('#progress').hidden = items.length < 2;
  get('#progress').textContent = say('ready', { n: count, total: items.length });
  preview(item);
  if (renderReport)
    showReport(item, showBefore, (before) => {
      showBefore = before;
      refresh();
      get('.comparison [aria-pressed=true]').focus({ preventScroll: true });
    });
  footer(item, count);
  if (filesDialog.open) renderList();
}

function select(index: number) {
  current = items.length ? (index + items.length) % items.length : 0;
  showBefore = false;
  get('#toast').hidden = true;
  refresh();
}

function stopZip() {
  zip?.abort();
  zip = undefined;
}

async function saveZip() {
  if (zip) return;
  const job = (zip = new AbortController());
  refresh(false);
  try {
    const archive = await makeZip(
      items.filter((i) => i.copy),
      job.signal,
    );
    if (!job.signal.aborted) download(archive, 'MetaClean.zip');
  } catch {
    if (!job.signal.aborted) notify('failed');
  } finally {
    if (job === zip) {
      zip = undefined;
      refresh(false);
    }
  }
}

function addFiles(files: File[]) {
  if (!files.length) return;
  const start = items.length;
  if (
    start + files.length > maxFiles ||
    items.reduce((sum, i) => sum + i.file.size, 0) + files.reduce((sum, f) => sum + f.size, 0) > maxBatch
  ) {
    notify('batchLimit');
    return;
  }
  stopZip();
  for (const file of files) {
    const item: Item = { file, error: validate(file) };
    items.push(item);
    if (!item.error) queue.add(item, 'scanning');
  }
  select(start);
}

function clearAll() {
  stopZip();
  queue.clear();
  items.length = 0;
  get('#announcement').textContent = '';
  filesDialog.close();
  select(0);
}

function bindInput() {
  get('#choose').onclick = get('#drop').onclick = () => input.click();
  input.onchange = () => {
    addFiles(Array.from(input.files ?? []));
    input.value = '';
  };
  get('#paste').onclick = async () => {
    try {
      const images: File[] = [];
      const clipboard = await navigator.clipboard.read();
      for (const item of clipboard) {
        const mime = item.types.find((type) => /^image\/(?:jpeg|png|webp)$/.test(type));
        if (mime) {
          const blob = await item.getType(mime);
          images.push(new File([blob], 'clipboard.' + mime.slice(6), { type: mime }));
        }
      }
      if (!images.length) notify('pasteError');
      else addFiles(images);
    } catch {
      notify('pasteError');
    }
  };
  document.addEventListener('paste', (event) => {
    if (document.querySelector('dialog[open]')) return;
    const images = Array.from(event.clipboardData?.files ?? []);
    if (images.length) {
      event.preventDefault();
      addFiles(images);
    } else notify('pasteError');
  });

  const drag = get('#drag');
  let depth = 0;
  window.addEventListener('dragenter', (event) => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    if (!document.querySelector('dialog[open]')) {
      depth++;
      drag.hidden = false;
    }
  });
  window.addEventListener('dragover', (event) => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (!depth) drag.hidden = true;
  });
  window.addEventListener('drop', (event) => {
    event.preventDefault();
    depth = 0;
    drag.hidden = true;
    if (!document.querySelector('dialog[open]')) addFiles(Array.from(event.dataTransfer?.files ?? []));
  });
}

mountIcons();
initControls(refresh);
bindInput();
get('#previous').onclick = () => select(current - 1);
get('#next').onclick = () => select(current + 1);
get('#queue').onclick = () => {
  renderList();
  get('#queue').setAttribute('aria-expanded', 'true');
  filesDialog.showModal();
};
filesDialog.onclose = () => get('#queue').setAttribute('aria-expanded', 'false');
get('#clear-all').onclick = clearAll;
get('#clear').onclick = () => {
  if (items.length <= 1) return clearAll();
  stopZip();
  const [removed] = items.splice(current, 1);
  queue.cancel(removed);
  select(Math.min(current, items.length - 1));
};

remove.onclick = () => {
  const pending = items.filter((i) => i.before && !i.copy && !i.busy);
  for (const item of pending) queue.add(item, 'cleaning');
  if (pending.length && !pending.includes(items[current])) select(items.indexOf(pending[0]));
  else refresh();
};

window.addEventListener('pagehide', clearAll);
refresh();
