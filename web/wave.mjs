const littleEndian = true;
const frameLimit = 0xffffffff;
const tag = (view, at) => String.fromCharCode(...new Uint8Array(view.buffer, at, 4));

export function waveHeader(format, frames) {
  const bytes = frames * format.frame_bytes;
  const size = 36 + bytes + (bytes % 2);
  if (!Number.isSafeInteger(size) || size > frameLimit) throw new Error("輸出超過 RIFF WAV 格式上限。");
  const view = new DataView(new ArrayBuffer(44));
  const text = (at, value) => new Uint8Array(view.buffer, at, value.length).set(new TextEncoder().encode(value));
  const u32 = (at, value) => view.setUint32(at, value, littleEndian);
  const u16 = (at, value) => view.setUint16(at, value, littleEndian);
  text(0, "RIFF"); u32(4, size); text(8, "WAVEfmt "); u32(16, 16);
  u16(20, 1); u16(22, format.channels); u32(24, format.sample_rate);
  u32(28, format.sample_rate * format.frame_bytes); u16(32, format.frame_bytes); u16(34, format.bits);
  text(36, "data"); u32(40, bytes);
  return view.buffer;
}

async function read(blob, from, length) {
  const buffer = await blob.slice(from, from + length).arrayBuffer();
  if (buffer.byteLength !== length) throw new Error("WAV 資料不完整。");
  return new DataView(buffer);
}

export async function inspectWave(blob) {
  const head = await read(blob, 0, 12);
  if (tag(head, 0) !== "RIFF" || tag(head, 8) !== "WAVE" || head.getUint32(4, littleEndian) + 8 !== blob.size) {
    throw new Error("需要完整的 RIFF/WAVE 檔案。");
  }
  let format = null;
  let data = null;
  let position = 12;
  while (position < blob.size) {
    const prefix = await read(blob, position, 8);
    const type = tag(prefix, 0);
    const size = prefix.getUint32(4, littleEndian);
    const start = position + 8;
    position = start + size + (size % 2);
    if (position > blob.size) throw new Error("WAV 區塊超過 RIFF 檔案邊界。");
    if (type === "fmt ") {
      if (format || (size !== 16 && size !== 18)) throw new Error("需要唯一的 PCM 格式區塊。");
      const values = await read(blob, start, size);
      const channels = values.getUint16(2, littleEndian);
      const sample_rate = values.getUint32(4, littleEndian);
      const bits = values.getUint16(14, littleEndian);
      const frame_bytes = channels * (bits / 8);
      if (values.getUint16(0, littleEndian) !== 1 || ![1, 2].includes(channels) ||
          ![16, 24].includes(bits) || !sample_rate || values.getUint16(12, littleEndian) !== frame_bytes ||
          values.getUint32(8, littleEndian) !== frame_bytes * sample_rate ||
          (size === 18 && values.getUint16(16, littleEndian) !== 0)) {
        throw new Error("需要格式一致的 16／24 位元單聲道或立體聲整數 PCM。");
      }
      format = { channels, sample_rate, bits, frame_bytes };
    } else if (type === "data") {
      if (data) throw new Error("WAV 包含多個音訊資料區塊。");
      data = { offset: start, size };
    }
  }
  if (!format || !data || data.size % format.frame_bytes) throw new Error("WAV 缺少格式、音訊資料或完整的取樣幀。");
  return { format, offset: data.offset, frames: data.size / format.frame_bytes };
}

const integer = value => /^\d+$/.test(value) && Number.isSafeInteger(Number(value));
const sameFormat = (a, b) => a.channels === b.channels && a.sample_rate === b.sample_rate && a.bits === b.bits;
const pad = new Uint8Array(1);

function pcmSample(view, at, width) {
  return width === 2 ? view.getInt16(at, littleEndian)
    : view.getUint16(at, littleEndian) | (view.getInt8(at + 2) << 16);
}

function applyFade(view, format, position, length, fade, inEdge, outEdge) {
  const width = format.bits / 8;
  const bytes = new Uint8Array(view.buffer);
  for (let at = 0; at < bytes.length; at += format.frame_bytes, position++) {
    const distance = Math.min(inEdge ? position : fade, outEdge ? length - position - 1 : fade);
    if (distance >= fade) continue;
    for (let channel = 0; channel < format.channels; channel++) {
      const n = at + channel * width;
      const sample = pcmSample(view, n, width);
      // Long fade windows can exceed safe integer multiplication for 24-bit PCM.
      const scaled = fade <= 1_000_000 ? Math.trunc(sample * distance / fade) : Number(BigInt(sample) * BigInt(distance) / BigInt(fade));
      bytes[n] = scaled;
      bytes[n + 1] = scaled >> 8;
      if (width === 3) bytes[n + 2] = scaled >> 16;
    }
  }
}

async function appendClip(parts, take, clip, fade, fadeIn, fadeOut) {
  const { source, offset, format } = take;
  const length = clip.end - clip.start;
  const edgeIn = Math.min(length, fadeIn ? fade : 0);
  const edgeOut = Math.max(edgeIn, length - (fadeOut ? fade : 0));
  const toByte = position => offset + (clip.start + position) * format.frame_bytes;
  const blockFrames = Math.floor(65536 / format.frame_bytes);
  async function appendEdge(begin, end) {
    for (let position = begin; position < end; position += blockFrames) {
      const count = Math.min(blockFrames, end - position);
      const view = await read(source, toByte(position), count * format.frame_bytes);
      applyFade(view, format, position, length, fade, fadeIn, fadeOut);
      parts.push(view.buffer);
    }
  }
  await appendEdge(0, edgeIn);
  if (edgeIn < edgeOut) parts.push(source.slice(toByte(edgeIn), toByte(edgeOut)));
  await appendEdge(edgeOut, length);
}

function waveFromPcm(header, size, parts) {
  return new Blob([header, ...parts, ...(size % 2 ? [pad] : [])], { type:"audio/wav" });
}

export async function spliceWaves(sources, tsv, fade = 0) {
  if (!Number.isInteger(fade) || fade < 0 || fade > frameLimit) throw new Error("淡化幀數須為有效的非負整數。");
  const lines = tsv.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  if (lines.at(-1) === "") lines.pop();
  if (lines.shift() !== "source\tstart_frame\tend_frame") throw new Error("TSV 表頭需包含 source、start_frame 和 end_frame。");
  if (!lines.length) throw new Error("剪輯清單沒有片段。");
  const takes = new Map();
  const clips = [];
  let format = null;
  let frames = 0;
  for (const [index, line] of lines.entries()) {
    const [name, startValue, endValue, ...extra] = line.split("\t");
    const row = index + 2;
    if (extra.length || !name.trim() || !integer(startValue) || !integer(endValue) || Number(startValue) >= Number(endValue)) {
      throw new Error("第 " + row + " 列的檔名或幀區間無效。");
    }
    if (!takes.has(name)) {
      const source = sources.get(name);
      if (!source) throw new Error("第 " + row + " 列找不到來源檔 " + name + "。");
      try { takes.set(name, { source, ...await inspectWave(source) }); }
      catch (error) { throw new Error(name + " · " + error.message); }
    }
    const take = takes.get(name);
    const start = Number(startValue), end = Number(endValue);
    format ??= take.format;
    if (!sameFormat(format, take.format) || end > take.frames) throw new Error("第 " + row + " 列格式不符或超出來源幀範圍。");
    clips.push({ source: name, start, end, output_start: frames });
    frames += end - start;
  }

  const header = waveHeader(format, frames);
  const parts = [];
  for (const [index, clip] of clips.entries()) {
    await appendClip(parts, takes.get(clip.source), clip, fade, index > 0, index < clips.length - 1);
  }
  const wave = waveFromPcm(header, frames * format.frame_bytes, parts), report = { format, frames, clips };

  async function compareJoin(index) {
    const current = await reviewJoin(wave, report, index);
    if (!fade) return { ...current, hardCut:null };
    const { start, end, boundary } = current;
    const before = clips[index - 1], after = clips[index];
    const slice = (clip, first, last) => {
      const { source, offset } = takes.get(clip.source);
      return source.slice(offset + first * format.frame_bytes, offset + last * format.frame_bytes);
    };
    const left = slice(before, before.end - (boundary - start), before.end);
    const right = slice(after, after.start, after.start + end - boundary);
    const edge = new Blob([left.slice(-format.frame_bytes), right.slice(0, format.frame_bytes)]);
    const channels = await readJoinSamples(edge, 0, format);
    const excerpt = waveFromPcm(waveHeader(format, end - start), left.size + right.size, [left, right]);
    return { ...current, hardCut:{ channels, excerpt } };
  }

  return { wave, report, compareJoin };
}


async function readJoinSamples(wave, offset, format) {
  const edge = await read(wave, offset, 2 * format.frame_bytes);
  const width = format.bits / 8;
  return Array.from({ length: format.channels }, (_, channel) => {
    const position = channel * width;
    const before = pcmSample(edge, position, width);
    const after = pcmSample(edge, format.frame_bytes + position, width);
    return { before, after, difference: after - before };
  });
}

export async function reviewJoin(wave, report, index) {
  if (!Number.isInteger(index) || index < 1 || index >= report.clips.length) {
    throw new Error("找不到這個接點。");
  }
  const { format, frames, offset } = await inspectWave(wave);
  const before = report.clips[index - 1], after = report.clips[index];
  const boundary = after.output_start;
  const beforeStart = before.output_start;
  const afterEnd = boundary + after.end - after.start;
  if (!sameFormat(format, report.format) || report.frames !== frames ||
      ![beforeStart, boundary, afterEnd].every(Number.isSafeInteger) ||
      beforeStart < 0 || beforeStart + before.end - before.start !== boundary ||
      beforeStart >= boundary || afterEnd <= boundary || afterEnd > frames) {
    throw new Error("接點座標與輸出 WAV 不符。");
  }
  const bytesAt = frame => offset + frame * format.frame_bytes;
  const channels = await readJoinSamples(wave, bytesAt(boundary - 1), format);

  const radius = Math.max(1, Math.floor(format.sample_rate / 4));
  const start = Math.max(beforeStart, boundary - radius);
  const end = Math.min(afterEnd, boundary + radius);
  const pcm = wave.slice(bytesAt(start), bytesAt(end));
  return { boundary, start, end, channels, excerpt: waveFromPcm(waveHeader(format, end - start), pcm.size, [pcm]) };
}
