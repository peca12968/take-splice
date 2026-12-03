import { spliceWaves, waveHeader } from "./wave.mjs";

const $ = id => document.getElementById(id);
const form = document.querySelector("form");
const active = { files: new Map(), urls: [], joinUrls: [], revision: 0, planLoad: 0, joinLoad: 0 };
const players = ["player", "join-player", "hard-player"].map($);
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
  active.output = undefined;
  clearJoin();
  $("join-review").open = false;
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

function clearJoin() {
  active.joinLoad++;
  for (const url of active.joinUrls) URL.revokeObjectURL(url);
  active.joinUrls = [];
  for (const prefix of ["join", "hard"]) {
    $(prefix + "-player").removeAttribute("src");
    $(prefix + "-player").load();
    $(prefix + "-wave").removeAttribute("href");
  }
  $("hard-join").hidden = true;
  $("join-result").hidden = true;
  $("join-status").textContent = "";
}

function showExcerpt(prefix, detail, filename) {
  const { channels, excerpt } = detail;
  $(prefix + "-samples").replaceChildren(...channels.map((values, channel) => {
    const label = channels.length === 1 ? "單聲道" : channel === 0 ? "左聲道" : "右聲道";
    const item = document.createElement("li");
    item.textContent = label + " · " + pretty.format(values.before) + " → " + pretty.format(values.after) +
      " · 差值 " + pretty.format(values.difference);
    return item;
  }));
  const url = URL.createObjectURL(excerpt);
  active.joinUrls.push(url);
  $(prefix + "-player").src = $(prefix + "-wave").href = url;
  $(prefix + "-wave").download = filename;
}

async function showJoin() {
  if (!active.output || !$("join-review").open) return;
  clearJoin();
  const token = active.joinLoad;
  $("join-status").textContent = "正在讀取接點…";
  const index = Number($("join").value);
  try {
    const detail = await active.output.compareJoin(index);
    const { start, end, boundary, hardCut } = detail;
    if (token !== active.joinLoad) return;
    $("join-status").textContent = "成品接點第 " + pretty.format(boundary) + " 幀 · 試聽 " +
      pretty.format(start) + " 至 " + pretty.format(end) + " 幀（不含尾端）";
    showExcerpt("join", detail, "take-splice-join-" + boundary + ".wav");
    if (hardCut) {
      showExcerpt("hard", hardCut, "take-splice-hard-join-" + boundary + ".wav");
      $("hard-join").hidden = false;
    }
    $("join-result").hidden = false;
  } catch (error) {
    if (token === active.joinLoad) $("join-status").textContent = "無法讀取接點。" + error.message;
  }
}

function output(result) {
  const { wave, report } = result;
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
  active.output = result;
  $("join").replaceChildren(...report.clips.slice(1).map((clip, index) =>
    new Option(pretty.format(clip.output_start) + " 幀 · " + report.clips[index].source + " → " + clip.source, index + 1)));
  $("join-review").hidden = report.clips.length < 2;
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
$("join").addEventListener("change", showJoin);
$("join-review").addEventListener("toggle", () => {
  if ($("join-review").open) showJoin();
  else clearJoin();
});
$("sample").addEventListener("click", loadSample);
for (const audio of players) {
  audio.addEventListener("play", () => {
    for (const other of players) if (other !== audio) other.pause();
  });
}

async function produce(openJoin = false) {
  const token = reset("正在產生 WAV…");
  try {
    const result = await spliceWaves(active.files, $("plan").value, $("fade").valueAsNumber);
    if (token === active.revision) {
      output(result);
      if (openJoin && !$("join-review").hidden) $("join-review").open = true;
    }
  } catch (error) {
    if (token === active.revision) feedback(error);
  }
}
form.addEventListener("submit", event => {
  event.preventDefault();
  produce();
});
loadSample();
if (new URLSearchParams(location.search).get("mode") === "compare") {
  $("fade").value = "240";
  produce(true);
}
