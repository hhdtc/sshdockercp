import { posix } from 'node:path';
import { destination, quote } from './security.js';

export function containerDirectoryPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.length > 4096 ||
    /[\u0000-\u001f\u007f]/.test(value) || value.split('/').some(part => part === '.' || part === '..')) {
    throw Error('Choose an absolute directory inside the container.');
  }
  return posix.normalize(value).replace(/\/$/, '') || '/';
}

export function intersectsMount(directory, mounts) {
  return mounts.some(({ Destination: mount }) =>
    directory === mount || directory === '/' || mount === '/' ||
    directory.startsWith(mount + '/') || mount.startsWith(directory + '/'));
}

export function containerDirectoryCommand(container, directory) {
  if (!/^[a-f0-9]{64}$/.test(container)) throw Error('Select a container.');
  const script = String.raw`
set -eu
if [ ! -d "$1" ]; then
  printf '%s\n' 'This directory does not exist in the selected container.' >&2
  exit 1
fi
if [ "$(readlink -f "$1")" != "$1" ]; then
  printf '%s\n' 'Choose a real directory instead of a symbolic link.' >&2
  exit 1
fi
cd "$1"
if [ ! -r . ]; then
  printf '%s\n' 'The container user cannot read this directory.' >&2
  exit 1
fi
for entry in ./* ./.[!.]* ./..?*; do
  if [ ! -L "$entry" ] && [ -d "$entry" ]; then
    printf '%s\0' "$entry"
  fi
done
`;
  return 'docker exec ' + quote(container) + ' sh -c ' + quote(script) +
    ' sh ' + quote(containerDirectoryPath(directory));
}

export function directorySelectionError(directory, mounts) {
  try {
    destination(directory);
  } catch (error) {
    return error.message;
  }
  return intersectsMount(directory, mounts)
    ? 'This directory intersects a mount and cannot be used for deployment.'
    : null;
}
