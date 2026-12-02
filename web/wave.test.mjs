import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { inspectWave, reviewJoin, spliceWaves, waveHeader } from "./wave.mjs";

const tool = fileURLToPath(new URL("../src/bin/Release/net10.0/take-splice.dll", import.meta.url));
const header = "source\tstart_frame\tend_frame";
const names = ["first take.wav", "second.wav"];

function chunk(name, bytes) {
  const info = Buffer.alloc(8);
  info.write(name, 0, 4, "ascii");
  info.writeUInt32LE(bytes.length, 4);
  return Buffer.concat([info, bytes, Buffer.alloc(bytes.length % 2)]);
}

function take(format, seed, reordered) {
  const frames = 9;
  const bytes = Buffer.alloc(frames * format.frame_bytes);
  const width = format.bits / 8;
  for (let at = 0; at < bytes.length; at += width) {
    const signed = (at + seed) % 2 ? (2 ** (format.bits - 1)) - 1 : -(2 ** (format.bits - 1));
    bytes.writeIntLE(signed + (at + seed) * (signed < 0 ? 1 : -1), at, width);
  }
  const basic = Buffer.from(waveHeader(format, frames));
  if (!reordered) return Buffer.concat([basic, bytes, Buffer.alloc(bytes.length % 2)]);
  const sections = [chunk("data", bytes), chunk("JUNK", Buffer.from([1, 2, 3])), basic.subarray(12, 36)];
  const prefix = basic.subarray(0, 12);
  prefix.writeUInt32LE(4 + sections.reduce((total, section) => total + section.length, 0), 4);
  return Buffer.concat([prefix, ...sections]);
}

test("browser matches the C# CLI in all PCM formats and fade cases", async t => {
  const parent = tmpdir();
  const directory = await mkdtemp(join(parent, "take-browser-"));
  assert.match(relative(parent, directory), /^take-browser-[^/\\]+$/);
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const channels of [1, 2]) {
    for (const bits of [16, 24]) {
      const format = { channels, bits, sample_rate: 48000, frame_bytes: channels * bits / 8 };
      const inputs = [take(format, 7, false), take(format, 13, true)];
      const sources = new Map();
      for (const [i, bytes] of inputs.entries()) {
        await writeFile(join(directory, names[i]), bytes);
        sources.set(names[i], new Blob([bytes]));
      }
      const plan = [header, names[0] + "\t1\t4", names[1] + "\t0\t3", names[0] + "\t2\t5"].join("\r\n");
      const path = join(directory, "plan.tsv");
      await writeFile(path, plan);
      for (const fade of [0, 4, 4_294_967_295]) {
        const target = join(directory, [channels, bits, fade].join("-") + ".wav");
        const cli = spawnSync("dotnet", [tool, path, target, "--edge-fade-frames", String(fade)], { encoding: "utf8" });
        assert.equal(cli.status, 0, cli.stderr);
        const result = await spliceWaves(sources, plan, fade);
        assert.deepEqual(result.report, JSON.parse(cli.stdout));
        assert.deepEqual(Buffer.from(await result.wave.arrayBuffer()), await readFile(target));
        assert.equal((await inspectWave(result.wave)).frames, 9);
        const seam = await reviewJoin(result.wave, result.report, 1);
        const wav = Buffer.from(await result.wave.arrayBuffer());
        const decoded = await inspectWave(result.wave);
        const width = format.bits / 8;
        const at = (frame, channel) => wav.readIntLE(decoded.offset + frame * format.frame_bytes + channel * width, width);
        assert.deepEqual([seam.start, seam.boundary, seam.end], [0, 3, 6]);
        assert.deepEqual(seam.channels, Array.from({ length: channels }, (_, channel) => {
          const before = at(2, channel);
          const after = at(3, channel);
          return { before, after, difference: after - before };
        }));
        const cut = await inspectWave(seam.excerpt);
        assert.equal(cut.frames, 6);
        assert.deepEqual(Buffer.from(await seam.excerpt.arrayBuffer()).subarray(cut.offset),
          wav.subarray(decoded.offset, decoded.offset + 6 * format.frame_bytes));
      }
    }
  }
});

test("invalid WAV and plans produce no output", async () => {
  const format = { channels: 1, bits: 24, sample_rate: 48000, frame_bytes: 3 };
  const valid = take(format, 11, true);
  const sources = new Map([["a.wav", new Blob([valid])], ["bad.wav", new Blob([valid.subarray(0, valid.length - 1)])]]);
  await assert.rejects(spliceWaves(sources, header + "\na.wav\t0\t10"), /超出/);
  await assert.rejects(spliceWaves(sources, header + "\nmissing.wav\t0\t1"), /找不到/);
  await assert.rejects(spliceWaves(sources, header + "\nbad.wav\t0\t1"), /RIFF/);
  await assert.rejects(spliceWaves(sources, header + "\na.wav\t0\t1", -1), /淡化幀數/);
});

test("join review clips at adjacent boundaries and pads odd PCM24 byte counts", async () => {
  const format = { channels: 1, bits: 24, sample_rate: 8, frame_bytes: 3 };
  const wave = values => {
    const pcm = Buffer.alloc(values.length * 3);
    values.forEach((value, index) => pcm.writeIntLE(value, index * 3, 3));
    return new Blob([waveHeader(format, values.length), pcm, Buffer.alloc(pcm.length % 2)]);
  };
  const files = new Map([["a.wav", wave([-8388608, -257, 7])], ["b.wav", wave([8388607])]]);
  const plan = header + "\na.wav\t0\t3\nb.wav\t0\t1\na.wav\t1\t3";
  const result = await spliceWaves(files, plan);
  const first = await reviewJoin(result.wave, result.report, 1);
  assert.deepEqual([first.start, first.boundary, first.end], [1, 3, 4]);
  assert.deepEqual(first.channels, [{ before: 7, after: 8388607, difference: 8388600 }]);
  assert.deepEqual(await first.excerpt.arrayBuffer(), await wave([-257, 7, 8388607]).arrayBuffer());
  const second = await reviewJoin(result.wave, result.report, 2);
  assert.deepEqual([second.start, second.boundary, second.end], [3, 4, 6]);
  assert.deepEqual(second.channels, [{ before: 8388607, after: -257, difference: -8388864 }]);
  assert.deepEqual(await second.excerpt.arrayBuffer(), await wave([8388607, -257, 7]).arrayBuffer());
  await assert.rejects(reviewJoin(result.wave, result.report, 0), /接點/);
  await assert.rejects(reviewJoin(result.wave, { ...result.report, frames: 10 }, 1), /座標/);
});
