import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";

// Keep large voice assets outside git and serve them from the dashboard origin.
const dir = "public/voice";
await mkdir(dir, { recursive: true });
async function asset(name, url, checksum) {
  const path = dir + "/" + name;
  const valid = (bytes) =>
    createHash("sha256").update(bytes).digest("hex") === checksum;
  if (valid(await readFile(path).catch(() => Buffer.alloc(0)))) return;
  const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok)
    throw new Error(
      "Could not load " + name + " (HTTP " + response.status + ")",
    );
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!valid(bytes)) throw new Error("Invalid voice asset " + name);
  await writeFile(path, bytes);
}
// Alan's dataset has separate restrictions. Keep it out of standard images,
// including when a developer switches back after an opt-in build.
const alan = process.env.VITE_ENABLE_ALAN === "1";
if (!alan) {
  for (const ext of ["onnx", "json", "txt"])
    await rm(dir + "/alan." + ext, { force: true });
}
const vosk = "vosk-model-small-en-us-0.15.zip";
const voices =
  "https://huggingface.co/rhasspy/piper-voices/resolve/58a8b9408e89ae616f72cdef2df05ebce43aa58d/en/en_GB/";
function piper(name, weights, config, card) {
  const url = voices + name + "/medium/";
  const model = url + "en_GB-" + name + "-medium.onnx";
  return Promise.all([
    asset(name + ".onnx", model, weights),
    asset(name + ".json", model + ".json", config),
    asset(name + ".txt", url + "MODEL_CARD", card),
  ]);
}
await Promise.all([
  asset(
    vosk,
    "https://alphacephei.com/vosk/models/" + vosk,
    "30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498",
  ),
  alan &&
    piper(
      "alan",
      "149984ff0aedb53d9d5a0051f5ce5d0532bca5237d7a8f16ec624d4d98904dd1",
      "7031e69a78c5341023de991664157704abc5c2e1e8068cdf0e91c7338fcfe685",
      "ad2fe3b0a3de14084a6704e2ec4649b4d237ffae288935deed405685b25f1228",
    ),
  piper(
    "alba",
    "1f9da809b6da1ef4190bb5dd6cce4f4af803274539e9cf9e0693085150bac3d7",
    "ed4b1f015a8aae5eb26d4bdeed7b712c660f5698a0dd954aa6df9c8be60b900b",
    "0190e1016a03c46c23f8e920f395a83fc82705ed1b49ba1ded185d7d8357dd6a",
  ),
  piper(
    "cori",
    "2e0a55e140de672aa19b182602b407607bd2e6c35fc6020c0b1516053c02e995",
    "7204f5ead17759278419129290e51ebb414f09f7ac6cd0e567532592956bbbac",
    "b1cdf93d1b0586941518677eb69c4ebd2db65573c57daeb7e45d3a658aae6cb8",
  ),
  asset(
    "onnxruntime.txt",
    "https://raw.githubusercontent.com/microsoft/onnxruntime/v1.24.3/LICENSE",
    "2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c",
  ),
  copyFile("node_modules/phonemizer/LICENSE", dir + "/apache-2.0.txt"),
]);
await writeFile(
  dir + "/notices.txt",
  [
    ...(alan
      ? [
          "Piper en_GB-alan-medium — dataset copyright 2022 Mycroft AI, all rights reserved. Not licensed for commercial use. See alan.txt. Model source: " +
            voices +
            "alan/medium/",
        ]
      : []),
    "Piper en_GB-alba-medium — see alba.txt. Model source: " +
      voices +
      "alba/medium/",
    "Piper en_GB-cori-medium — see cori.txt. Model source: " +
      voices +
      "cori/medium/",
    "ONNX Runtime Web, Microsoft Corporation — see onnxruntime.txt",
    "Phonemizer.js by Xenova — Apache License 2.0",
    "Vosk Browser by Ciaran O'Reilly and Lichess contributors — Apache License 2.0",
    "Vosk US English model 0.15, Copyright 2020 Alpha Cephei Inc — Apache License 2.0",
    "See apache-2.0.txt",
  ].join("\n"),
);

// This pinned Emscripten build constructs JS functions at runtime. Use ordinary
// closures for its two bindings so workers can keep the dashboard's strict CSP.
const original = await readFile(
  "node_modules/@lichess-org/vosk-browser/dist/vosk.worker.js",
  "utf8",
);
const worker = original
  .replace(
    /function usesDestructorStack\([\s\S]*?(?=var heap32VectorToArray)/,
    `
function craftInvokerFunction(name, types, classType, invoke, fn) {
  return createNamedFunction(name, function (...args) {
    const destructors = [];
    const wired = [];
    if (types[1] && classType) wired.push(types[1].toWireType(destructors, this));
    for (let i = 2; i < types.length; i++)
      wired.push(types[i].toWireType(destructors, args[i - 2]));
    const result = invoke(fn, ...wired);
    runDestructors(destructors);
    if (types[0].name !== "void") return types[0].fromWireType(result);
  });
}
`,
  )
  .replace(
    /var __emval_get_method_caller = [\s\S]*?(?=var __emval_run_destructors)/,
    `
var __emval_get_method_caller = (count, pointer, kind) => {
  const [ret, ...types] = emval_lookupTypes(count, pointer);
  return emval_addMethodCaller((obj, func, ref, address) => {
    const args = types.map(type => {
      const value = type.readValueFromPointer(address);
      address += type.argPackAdvance;
      return value;
    });
    const result = kind === 1 ? Reflect.construct(func, args) : func.apply(obj, args);
    if (!ret.isVoid) return emval_returnValue(ret, ref, result);
  });
};
`,
  );
if (worker.includes("newFunc(") || original === worker)
  throw new Error("Unexpected Vosk bindings");
await writeFile(
  dir + "/vosk.worker.js",
  "// Harbormaster modified the Emscripten bindings for CSP. See notices.txt.\n" +
    worker,
);
