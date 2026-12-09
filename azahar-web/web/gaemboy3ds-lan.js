// "PCで遊ぶ（同じWi-Fi）" on the PC tab: opens the game server of a PC in the home network
// (azahar-web/scripts/lan-play-server.py). This https page cannot load that http server's files, so
// the button just navigates there; the address is remembered on this device only.
export const LAN_KEY = 'gb3ds-lan-play-address';
export const LAN_DEFAULT_PORT = 8765;

function privateHost(host) {
  if (host === 'localhost' || /\.local$/.test(host)) return true;
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (m.slice(1).some((n) => Number(n) > 255)) return false;
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

// "192.168.1.10", "192.168.1.10:8765", "http://my-pc.local:8765/" → "http://host:port/"; null when
// it is not a home-network address (private IPv4, localhost or a .local name).
export function normalizeLanAddress(text) {
  let value = String(text || '').trim();
  if (!value) return null;
  if (!/^[a-z]+:\/\//i.test(value)) value = `http://${value}`;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'http:' || url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  if (!privateHost(host)) return null;
  return `http://${host}:${url.port || LAN_DEFAULT_PORT}/`;
}

export function loadLanAddress(storage = globalThis.localStorage) {
  try { return normalizeLanAddress(storage?.getItem(LAN_KEY)); } catch { return null; }
}

export function saveLanAddress(address, storage = globalThis.localStorage) {
  try { storage?.setItem(LAN_KEY, address); } catch { /* not remembered */ }
}

export function initLanPlay({ go = (url) => { location.href = url; } } = {}) {
  const $ = (id) => document.getElementById(id);
  const box = $('lan-play');
  if (!box) return;
  const form = $('lan-form');
  const input = $('lan-address');
  const error = $('lan-error');
  const where = $('lan-where');
  const show = () => {
    const address = loadLanAddress();
    where.textContent = address ? address.replace(/^http:\/\/|\/$/g, '') : '未設定';
  };
  const edit = () => {
    form.hidden = false;
    error.textContent = '';
    input.value = (loadLanAddress() || '').replace(/^http:\/\/|\/$/g, '');
    input.focus();
  };
  $('lan-open').onclick = () => {
    const address = loadLanAddress();
    if (address) go(address); else edit();
  };
  $('lan-edit').onclick = edit;
  $('lan-cancel').onclick = () => { form.hidden = true; };
  form.onsubmit = (event) => {
    event.preventDefault();
    const address = normalizeLanAddress(input.value);
    if (!address) {
      error.textContent = '家のネットワークのアドレス（例: 192.168.1.10:8765）を入れてください。';
      return;
    }
    saveLanAddress(address);
    form.hidden = true;
    show();
    go(address);
  };
  show();
}
