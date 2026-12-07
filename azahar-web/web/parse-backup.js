// Accept only the stored ZIP32 format emitted by this app. Validate everything before writing.
export function parseBackup(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes.length > 32 * 1024 * 1024) throw new Error('復元できるZIPは32MBまでです。');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries = [], names = new Set();
  const need = (offset, length) => { if (offset < 0 || offset + length > bytes.length) throw new Error('ZIPが途切れています。'); };
  const u16 = offset => { need(offset, 2); return view.getUint16(offset, true); };
  const u32 = offset => { need(offset, 4); return view.getUint32(offset, true); };
  const crc = data => { let c = 0xffffffff; for (const b of data) { c ^= b; for (let i=0;i<8;i++) c = (c>>>1) ^ ((c&1) ? 0xedb88320 : 0); } return (c ^ 0xffffffff) >>> 0; };
  let offset = 0;
  while (u32(offset) === 0x04034b50) {
    need(offset, 30);
    const flags=u16(offset+6), method=u16(offset+8), size=u32(offset+18), unpacked=u32(offset+22);
    if ((flags & ~0x800) || method !== 0 || size !== unpacked) throw new Error('このアプリで出力した無圧縮ZIPを選択してください。');
    const nl=u16(offset+26), extra=u16(offset+28), start=offset+30+nl+extra;
    need(offset+30,nl); need(start,size);
    const name=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(offset+30,offset+30+nl));
    if (!name || name.includes('\\') || name.includes(':') || /[\x00-\x1f]/.test(name) || name.split('/').some(v=>!v||v==='.'||v==='..') || names.has(name)) throw new Error('ZIPの保存先パスが不正です。');
    if (entries.length >= 4096) throw new Error('ZIP内のファイルが多すぎます。');
    const data=bytes.slice(start,start+size), checksum=u32(offset+14);
    if (crc(data)!==checksum) throw new Error('ZIPのチェックサムが一致しません。');
    names.add(name); entries.push({name,data,offset,checksum}); offset=start+size;
  }
  const centralStart=offset;
  for (const entry of entries) {
    need(offset,46);
    if (u32(offset)!==0x02014b50 || u32(offset+42)!==entry.offset || u32(offset+16)!==entry.checksum || u32(offset+20)!==entry.data.length || u16(offset+10)!==0) throw new Error('ZIPの索引が不正です。');
    const nl=u16(offset+28), el=u16(offset+30), cl=u16(offset+32);
    need(offset+46,nl+el+cl);
    if (new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(offset+46,offset+46+nl))!==entry.name) throw new Error('ZIPのファイル名が一致しません。');
    offset+=46+nl+el+cl;
  }
  need(offset,22);
  if (u32(offset)!==0x06054b50 || u16(offset+4)||u16(offset+6)||u16(offset+8)!==entries.length||u16(offset+10)!==entries.length||u32(offset+12)!==offset-centralStart||u32(offset+16)!==centralStart||offset+22+u16(offset+20)!==bytes.length) throw new Error('ZIPの終端が不正です。');
  if (!entries.length) throw new Error('空のバックアップです。');
  return entries;
}
