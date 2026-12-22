const pattern = 'src/**/*.ts';
const path = 'src/main.ts';
let r = '';
for (let i = 0; i < pattern.length; i++) {
  const ch = pattern[i];
  if (ch === '*') {
    if (pattern[i + 1] === '*') {
      r += '.*';
      i++;
      if (pattern[i + 1] === '/') i++;
    } else {
      r += '[^/]*';
    }
  } else if (ch === '?') {
    r += '[^/]';
  } else {
    r += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
}
console.log('r:', r);
console.log('regex:', '^' + r + '$');
console.log('matches:', new RegExp('^' + r + '$').test(path));
