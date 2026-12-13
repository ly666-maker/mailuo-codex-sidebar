import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { validId } from './catalog.mjs';

export function desktopUrl(id, panel) {
  if (!validId(id)) throw new RangeError('对话编号无效。');
  const uri = new URL('codex://threads/' + id);
  if (panel) {
    if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/#ticket=[\w-]{43}$/.test(panel))
      throw new RangeError('侧栏地址无效。');
    uri.searchParams.set('browserUrl', panel);
    uri.searchParams.set('browserTabId', 'mailuo-' + id);
  }
  return uri.href;
}

export async function openDesktop(id, panel) {
  const uri = desktopUrl(id, panel);
  const win = process.platform === 'win32';
  const program = win ? join(process.env.SystemRoot, 'System32', 'rundll32.exe')
    : process.platform === 'darwin' ? 'open' : 'xdg-open';
  await promisify(execFile)(program, win ? ['url.dll,FileProtocolHandler', uri] : [uri],
    {windowsHide:true, timeout:5000});
}
