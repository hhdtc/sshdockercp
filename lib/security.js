import { randomBytes, scryptSync, createCipheriv, createDecipheriv } from 'node:crypto';
export const quote = value => "'" + String(value).replaceAll("'", "'\\''") + "'";
export function destination(value) {
  if (typeof value !== 'string' || !/^\/(?:[A-Za-z0-9_.-]+\/){1,}[A-Za-z0-9_.-]+$/.test(value) || value.split('/').some(x => x === '.' || x === '..') || /^\/(proc|sys|dev|etc|bin|sbin|lib|usr|run|boot)(\/|$)/.test(value)) throw Error('Use an absolute project directory at least two levels deep, e.g. /var/www/html. System directories are blocked.');
  return value;
}
export function relative(value) {
  if (typeof value !== 'string' || !value || value.length > 1024 || value.startsWith('/') || value.includes('\\') || value.split('/').some(x => !x || x === '.' || x === '..' || !/^[\p{L}\p{N}_. @()+,-]+$/u.test(x))) throw Error('Unsafe upload path: ' + String(value).slice(0, 100));
  return value;
}
export function seal(data, passphrase) {
  const salt = randomBytes(16), iv = randomBytes(12), key = scryptSync(passphrase, salt, 32);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const payload = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final()]);
  return JSON.stringify({salt:salt.toString('base64'),iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),payload:payload.toString('base64')});
}
export function unseal(text, passphrase) {
  const v = JSON.parse(text), key = scryptSync(passphrase, Buffer.from(v.salt,'base64'),32);
  const decipher = createDecipheriv('aes-256-gcm',key,Buffer.from(v.iv,'base64'));
  decipher.setAuthTag(Buffer.from(v.tag,'base64'));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(v.payload,'base64')),decipher.final()]));
}
