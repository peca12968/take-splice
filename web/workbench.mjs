import { spliceWaves, waveHeader } from "./wave.mjs";

const $ = id => document.getElementById(id);
const form = document.querySelector("form");
const active = { files: new Map(), urls: [], revision: 0, planLoad: 0 };
const pretty = new Intl.NumberFormat("zh-TW");
const synthFormat = { channels: 2, sample_rate: 48000, bits: 16, frame_bytes: 4 };

function audioSample(leftPeriod, rightPeriod) {
  const length = synthFormat.sample_rate;
  const pcm = new DataView(new ArrayBuffer(length * 4));
  const sample = (frame, period) => 12000 - Math.floor(48000 * Math.abs(frame % period - period / 2) / period);
  for (let frame = 0; frame < length; frame++) {
    pcm.setInt16(frame * 4, sample(frame, leftPeriod), true);
    pcm.setInt16(frame * 4 + 2, sample(frame, rightPeriod), true);
  }
  return new Blob([waveHeader(synthFormat, length), pcm.buffer], { type: "audio/wav" });
}

function reset(message) {
  active.revision++;
  $("player").removeAttribute("src");
  $("player").load();
  $("wave").removeAttribute("href");
  $("report").removeAttribute("href");
  for (const url of active.urls) URL.revokeObjectURL(url);
  active.urls = [];
  $("result").hidden = true;
  $("error").hidden = true;
  $("status").textContent = message;
  return active.revision;
}

function feedback(error) {
  $("status").textContent = "未產生 WAV";
  $("error").textContent = error.message;
  $("error").hidden = false;
}

function showSources() {
  $("sources").textContent = active.files.size ? [...active.files.keys()].join("、") : "尚未選擇來源 WAV。";
}

function loadSample() {
  active.planLoad++;
  $("files").value = "";
  $("plan-file").value = "";
  active.files = new Map([["first.wav", audioSample(120, 160)], ["second.wav", audioSample(200, 240)]]);
  $("plan").value = "source\tstart_frame\tend_frame\nfirst.wav\t24000\t48000\nsecond.wav\t99\t24100\nfirst.wav\t24000\t36000\n";
  $("fade").value = "0";
  reset("已載入合成來源與剪輯清單。");
  showSources();
}

function output(wave, report) {
  active.urls = [URL.createObjectURL(wave),
    URL.createObjectURL(new Blob([JSON.stringify(report, null, 2) + "\n"], { type: "application/json" }))];
  [$("wave").href, $("report").href] = active.urls;
  $("player").src = active.urls[0];
  const format = report.format;
  $("format").textContent = pretty.format(format.sample_rate) + " Hz · " + format.bits + " 位元 · " +
    (format.channels === 2 ? "立體聲" : "單聲道") + " · " + pretty.format(report.frames) + " 幀";
  $("clips").replaceChildren(...report.clips.map(clip => {
    const item = document.createElement("li");
    item.textContent = clip.source + " · 來源 " + clip.start + "–" + clip.end + " · 輸出起始幀 " + clip.output_start;
    return item;
  }));
  $("result").hidden = false;
  $("status").textContent = "已產生 WAV";
}

$("files").addEventListener("change", event => {
  reset("來源檔已更新。");
  const files = [...event.currentTarget.files];
  active.files = new Map(files.map(file => [file.name, file]));
  if (active.files.size < files.length) {
    active.files.clear();
    feedback(new Error("選取的 WAV 有同名檔，請重新選取。"));
  }
  showSources();
});
$("plan-file").addEventListener("change", async event => {
  const file = event.currentTarget.files[0];
  event.currentTarget.value = "";
  if (!file) return;
  const id = ++active.planLoad;
  reset("正在讀取 TSV。");
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
    if (id !== active.planLoad) return;
    $("plan").value = text;
    reset("剪輯清單已更新。");
  } catch {
    if (id === active.planLoad) feedback(new Error("無法讀取 UTF-8 的 TSV 檔案。"));
  }
});
$("plan").addEventListener("input", () => {
  active.planLoad++;
  reset("剪輯清單已更新。");
});
$("fade").addEventListener("input", () => reset("淡化值已更新。"));
$("sample").addEventListener("click", loadSample);
form.addEventListener("submit", async event => {
  event.preventDefault();
  const token = reset("正在產生 WAV…");
  try {
    const result = await spliceWaves(active.files, $("plan").value, $("fade").valueAsNumber);
    if (token === active.revision) output(result.wave, result.report);
  } catch (error) {
    if (token === active.revision) feedback(error);
  }
});
loadSample();
