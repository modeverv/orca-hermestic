// 発言用の小さなMarkdown表示。HTMLは解釈せず、必ず文字として置く。
const el = (tag, ...children) => { const node = document.createElement(tag); node.append(...children); return node }

export function inline(text, colorOf) {
  const out = []
  let at = 0
  for (const hit of text.matchAll(/`([^`]+)`|\*\*(.+?)\*\*|\[([^\]]+)\]\((\S+?)\)|(?<![\w.])@([a-z]+\d*|議長|全員)/gi)) {
    out.push(text.slice(at, hit.index))
    if (hit[1]) out.push(el('code', hit[1]))
    else if (hit[2]) out.push(el('strong', ...inline(hit[2], colorOf)))
    else if (hit[3]) { const link = el('span', hit[3]); link.title = hit[4]; link.style.textDecoration = 'underline dotted'; out.push(link) }
    else { const who = el('span', hit[0]); who.className = 'at'; const color = colorOf(hit[5].toLowerCase()); if (color) who.style.setProperty('--who', color); out.push(who) }
    at = hit.index + hit[0].length
  }
  out.push(text.slice(at))
  return out.filter((part) => part !== '')
}

export function markdown(source, colorOf = () => null) {
  const lines = source.replace(/\r/g, '').split('\n')
  const root = document.createDocumentFragment()
  const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim())
  const item = /^(\s*)([-*・]|\d+[.)])\s+(.*)$/
  for (let i = 0; i < lines.length;) {
    const line = lines[i]
    if (!line.trim()) { i++; continue }
    if (/^\s*```/.test(line)) {
      const code = []
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i])
      i++
      root.append(el('pre', el('code', code.join('\n'))))
    } else if (/^#{1,6}\s/.test(line)) { root.append(el('h4', ...inline(line.replace(/^#+\s*/, ''), colorOf))); i++ }
    else if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) { root.append(el('hr')); i++ }
    else if (line.includes('|') && /^[\s|:-]*-[\s|:-]*$/.test(lines[i + 1] || '') && lines[i + 1].includes('|')) {
      const row = (tag, text) => el('tr', ...cells(text).map((cell) => el(tag, ...inline(cell, colorOf))))
      const table = el('table', row('th', line))
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) table.append(row('td', lines[i]))
      const wrap = el('div', table); wrap.className = 'table'; root.append(wrap)
    } else if (item.test(line)) {
      const list = el(/\d/.test(line.match(item)[2]) ? 'ol' : 'ul')
      if (list.tagName === 'OL') list.start = parseInt(line.match(item)[2])
      for (; i < lines.length && item.test(lines[i]); i++) {
        const [, indent, , text] = lines[i].match(item)
        const li = el('li', ...inline(text, colorOf))
        if (indent.length >= 2) li.style.marginLeft = '1em'
        list.append(li)
      }
      root.append(list)
    } else {
      const p = el('p')
      for (; i < lines.length && lines[i].trim() && !/^(#{1,6}\s|\s*```)/.test(lines[i]) && !item.test(lines[i]); i++) {
        if (p.childNodes.length) p.append(el('br'))
        p.append(...inline(lines[i].replace(/^>\s?/, ''), colorOf))
      }
      root.append(p)
    }
  }
  return root
}
