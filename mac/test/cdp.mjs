// Opens a page of the running app through its debugging port (used by the checks on GitHub's Mac).
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export async function connect(port) {
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    try { page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page'); } catch {}
    if (!page) await sleep(500);
  }
  if (!page) throw new Error('MyNote did not open');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let n = 0; const waits = new Map(), handlers = {};
  ws.onmessage = m => {
    const d = JSON.parse(m.data);
    if (waits.has(d.id)) { waits.get(d.id)(d.result); waits.delete(d.id); } else if (handlers[d.method]) handlers[d.method](d.params);
  };
  const send = (method, params = {}) => new Promise(r => { waits.set(++n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const js = async expression => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
  const ready = async () => { for (let i = 0; i < 60; i++) { if (await js('!!(window.__boot && window.__boot.done && window.MyNoteAndroid)')) return; await sleep(500); } throw new Error('the page did not start'); };
  return { send, js, ready, on: (method, fn) => { handlers[method] = fn; }, close: () => ws.close() };
}
