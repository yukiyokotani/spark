import { _ as __wbg_init, g as get_lod_tree_level, n as new_traverse_lod_trees, u as update_lod_trees, d as dispose_lod_tree, i as init_lod_tree, a as new_shared_lod_tree, b as new_lod_tree, c as bhatt_lod_extsplats, t as tiny_lod_extsplats, e as bhatt_lod_packedsplats, f as tiny_lod_packedsplats, h as decode_to_extsplats, j as decode_to_gsplatarray, k as decode_to_packedsplats, l as decode_to_csplatarray, s as sort32_splats, m as sort_splats } from "./spark_worker_rs-ikg-JWaZ.js";
const rpcHandlers = {
  sortSplats16,
  sortSplats32,
  loadPackedSplats,
  loadExtSplats,
  tinyLodPackedSplats,
  qualityLodPackedSplats,
  tinyLodExtSplats,
  qualityLodExtSplats,
  newLodTree,
  newSharedLodTree,
  initLodTree,
  disposeLodTree,
  updateLodTrees,
  traverseLodTrees,
  getLodTreeLevel
};
async function onMessage(event) {
  const {
    id,
    name,
    args
  } = event.data;
  try {
    const handler = rpcHandlers[name];
    if (!handler) {
      throw new Error(`Unknown worker RPC: ${name}`);
    }
    const sendStatus = (data) => {
      self.postMessage(
        { id, status: data },
        { transfer: getTransferable(data) }
      );
    };
    const result = await handler(args, { sendStatus });
    self.postMessage({ id, result }, { transfer: getTransferable(result) });
  } catch (error) {
    console.warn(`Worker error: ${error}`);
    self.postMessage({ id, error }, { transfer: getTransferable(error) });
  }
}
function sortSplats16({
  numSplats,
  readback,
  ordering
}) {
  const activeSplats = sort_splats(numSplats, readback, ordering);
  return { activeSplats, readback, ordering };
}
function sortSplats32({
  numSplats,
  readback,
  ordering
}) {
  const activeSplats = sort32_splats(numSplats, readback, ordering);
  return { activeSplats, readback, ordering };
}
async function decodeBytesUrl({
  decoder,
  fileBytes,
  url,
  requestHeader,
  withCredentials,
  stream,
  streamLength,
  sendStatus
}) {
  if (fileBytes) {
    const CHUNK_SIZE = 1048576;
    for (let i = 0; i < fileBytes.length; i += CHUNK_SIZE) {
      decoder.push(
        fileBytes.subarray(i, Math.min(i + CHUNK_SIZE, fileBytes.length))
      );
    }
  } else if (url || stream) {
    let readStream;
    let total = 0;
    if (url) {
      const request = new Request(url, {
        headers: requestHeader ? new Headers(requestHeader) : void 0,
        credentials: withCredentials ? "include" : "same-origin"
      });
      const response = await fetch(request);
      if (!response.ok || !response.body) {
        throw new Error(
          `Failed to fetch "${url}": ${response.status} ${response.statusText}`
        );
      }
      readStream = response.body.getReader();
      const contentLength = Number.parseInt(
        response.headers.get("Content-Length") || "0"
      );
      total = Number.isNaN(contentLength) ? 0 : contentLength;
    } else if (stream) {
      readStream = stream.getReader();
      total = streamLength ?? 0;
    } else {
      throw new Error("No url or stream provided");
    }
    let loaded = 0;
    while (true) {
      const { done, value } = await readStream.read();
      if (done) {
        break;
      }
      loaded += value.length;
      sendStatus({ loaded, total });
      decoder.push(value);
    }
  } else {
    throw new Error("No url or fileBytes provided");
  }
  const decoded = decoder.finish();
  return decoded;
}
function toPackedResult(packed) {
  return {
    numSplats: packed.numSplats,
    packedArray: packed.packed,
    extra: {
      sh1: packed.sh1,
      sh2: packed.sh2,
      sh3: packed.sh3,
      lodTree: packed.lodTree
    },
    splatEncoding: packed.splatEncoding
  };
}
async function loadPackedSplats({
  url,
  requestHeader,
  withCredentials,
  fileBytes,
  fileType,
  pathName,
  stream,
  streamLength,
  encoding,
  lod,
  lodBase,
  lodAbove,
  nonLod
}, {
  sendStatus
}) {
  if (!lod) {
    const decoder2 = decode_to_packedsplats(fileType, pathName ?? url, encoding);
    const decoded2 = await decodeBytesUrl({
      decoder: decoder2,
      fileBytes,
      url,
      requestHeader,
      withCredentials,
      stream,
      streamLength,
      sendStatus
    });
    const result2 = toPackedResult(decoded2);
    if (result2.splatEncoding.lodOpacity) {
      return { lodSplats: result2 };
    }
    return result2;
  }
  const decoder = decode_to_csplatarray(fileType, pathName ?? url, encoding);
  const decoded = await decodeBytesUrl({
    decoder,
    fileBytes,
    url,
    requestHeader,
    withCredentials,
    stream,
    streamLength,
    sendStatus
  });
  if (decoded.has_lod()) {
    const result2 = toPackedResult(
      decoded.to_packedsplats_lod()
    );
    return { lodSplats: result2 };
  }
  if (lodAbove !== void 0) {
    if (decoded.len() < lodAbove) {
      return toPackedResult(decoded.to_packedsplats());
    }
  }
  let result = {};
  if (nonLod) {
    result = toPackedResult(decoded.to_packedsplats());
  }
  const initialSplats = decoded.len();
  const lodStart = performance.now();
  if (lod === "quality") {
    const base = Math.max(1.1, Math.min(2, lodBase ?? 1.25));
    decoded.bhatt_lod(base);
  } else {
    const base = Math.max(1.1, Math.min(2, lodBase ?? 1.5));
    decoded.tiny_lod(base, false);
  }
  const lodDuration = performance.now() - lodStart;
  console.log(
    `${lod === "quality" ? "Bhatt" : "Tiny"} LoD: ${initialSplats} -> ${decoded.len()} (${lodDuration} ms)`
  );
  const lodPacked = decoded.to_packedsplats_lod();
  result.lodSplats = toPackedResult(lodPacked);
  return result;
}
function toExtResult(packed) {
  return {
    numSplats: packed.numSplats,
    extArrays: [packed.ext0, packed.ext1],
    extra: {
      sh1: packed.sh1,
      sh2: packed.sh2,
      sh3a: packed.sh3a,
      sh3b: packed.sh3b,
      lodTree: packed.lodTree
    }
  };
}
async function loadExtSplats({
  url,
  requestHeader,
  withCredentials,
  fileBytes,
  fileType,
  pathName,
  stream,
  streamLength,
  lod,
  lodBase,
  lodAbove,
  nonLod
}, {
  sendStatus
}) {
  if (!lod) {
    const decoder2 = decode_to_extsplats(fileType, pathName ?? url);
    const decoded2 = await decodeBytesUrl({
      decoder: decoder2,
      fileBytes,
      url,
      requestHeader,
      withCredentials,
      stream,
      streamLength,
      sendStatus
    });
    const result2 = toExtResult(decoded2);
    if (result2.extra.lodTree) {
      return { lodSplats: result2 };
    }
    return result2;
  }
  const decoder = decode_to_gsplatarray(fileType, pathName ?? url);
  const decoded = await decodeBytesUrl({
    decoder,
    fileBytes,
    url,
    requestHeader,
    withCredentials,
    stream,
    streamLength,
    sendStatus
  });
  if (decoded.has_lod()) {
    return {
      lodSplats: toExtResult(decoded.to_extsplats_lod())
    };
  }
  if (lodAbove !== void 0) {
    if (decoded.len() < lodAbove) {
      return toExtResult(decoded.to_extsplats());
    }
  }
  let result = {};
  if (nonLod) {
    result = toExtResult(decoded.to_extsplats());
  }
  const initialSplats = decoded.len();
  const lodStart = performance.now();
  if (lod === "quality") {
    const base = Math.max(1.1, Math.min(2, lodBase ?? 1.75));
    decoded.bhatt_lod(base);
  } else {
    const base = Math.max(1.1, Math.min(2, lodBase ?? 1.5));
    decoded.tiny_lod(base, false);
  }
  const lodDuration = performance.now() - lodStart;
  console.log(
    `${lod === "quality" ? "Bhatt" : "Tiny"} LoD: ${initialSplats} -> ${decoded.len()} (${lodDuration} ms)`
  );
  const lodPacked = decoded.to_extsplats_lod();
  result.lodSplats = toExtResult(lodPacked);
  return result;
}
async function tinyLodPackedSplats({
  numSplats,
  packedArray,
  extra,
  lodBase,
  rgba,
  encoding
}) {
  const base = Math.max(1.1, Math.min(2, lodBase ?? 1.5));
  const lodStart = performance.now();
  const filter = false;
  const decoded = tiny_lod_packedsplats(
    numSplats,
    packedArray,
    extra,
    base,
    filter,
    rgba,
    encoding
  );
  const lodDuration = performance.now() - lodStart;
  const result = toPackedResult(decoded);
  console.log(
    `Tiny LoD: ${numSplats} -> ${result.numSplats} (${lodDuration} ms)`
  );
  return result;
}
async function qualityLodPackedSplats({
  numSplats,
  packedArray,
  extra,
  lodBase,
  rgba,
  encoding
}) {
  const base = Math.max(1.1, Math.min(2, lodBase ?? 1.75));
  const lodStart = performance.now();
  const decoded = bhatt_lod_packedsplats(
    numSplats,
    packedArray,
    extra,
    base,
    rgba,
    encoding
  );
  const lodDuration = performance.now() - lodStart;
  const result = toPackedResult(decoded);
  console.log(
    `Bhatt LoD: ${numSplats} -> ${result.numSplats} (${lodDuration} ms)`
  );
  return result;
}
async function tinyLodExtSplats({
  numSplats,
  extArrays,
  extra,
  lodBase,
  rgba,
  encoding
}) {
  const base = Math.max(1.1, Math.min(2, lodBase ?? 1.5));
  const lodStart = performance.now();
  const filter = false;
  const decoded = tiny_lod_extsplats(
    numSplats,
    extArrays[0],
    extArrays[1],
    extra,
    base,
    filter,
    rgba
  );
  const lodDuration = performance.now() - lodStart;
  const result = toExtResult(decoded);
  console.log(
    `Tiny LoD: ${numSplats} -> ${result.numSplats} (${lodDuration} ms)`
  );
  return result;
}
async function qualityLodExtSplats({
  numSplats,
  extArrays,
  extra,
  lodBase,
  rgba,
  encoding
}) {
  const base = Math.max(1.1, Math.min(2, lodBase ?? 1.75));
  const lodStart = performance.now();
  const decoded = bhatt_lod_extsplats(
    numSplats,
    extArrays[0],
    extArrays[1],
    extra,
    base,
    rgba
  );
  const lodDuration = performance.now() - lodStart;
  const result = toExtResult(decoded);
  console.log(
    `Bhatt LoD: ${numSplats} -> ${result.numSplats} (${lodDuration} ms)`
  );
  return result;
}
function newLodTree({
  capacity
}) {
  const { lodId } = new_lod_tree(capacity);
  return { lodId };
}
function newSharedLodTree({
  lodId
}) {
  const { lodId: newLodId } = new_shared_lod_tree(lodId);
  return { lodId: newLodId };
}
function initLodTree({
  numSplats,
  lodTree
}) {
  const { lodId, chunkToPage } = init_lod_tree(numSplats, lodTree);
  return { lodId, chunkToPage };
}
function disposeLodTree({ lodId }) {
  dispose_lod_tree(lodId);
}
function updateLodTrees({
  ranges
}) {
  const lodIds = new Uint32Array(ranges.map(({ lodId }) => lodId));
  const pageBases = new Uint32Array(ranges.map(({ pageBase }) => pageBase));
  const chunkBases = new Uint32Array(ranges.map(({ chunkBase }) => chunkBase));
  const counts = new Uint32Array(ranges.map(({ count }) => count));
  const lodTreeData = ranges.map(({ lodTreeData: lodTreeData2 }) => lodTreeData2);
  update_lod_trees(
    lodIds,
    pageBases,
    chunkBases,
    counts,
    lodTreeData
  );
}
function traverseLodTrees({
  maxSplats,
  pixelScaleLimit,
  lastPixelLimit,
  fovXdegrees,
  fovYdegrees,
  instances
}) {
  const keyInstances = Object.entries(instances);
  const lodIds = new Uint32Array(
    keyInstances.map(([_key, instance]) => instance.lodId)
  );
  const rootPages = new Uint32Array(
    keyInstances.map(([_key, instance]) => instance.rootPage ?? 4294967295)
  );
  const viewToObjects = new Float32Array(
    keyInstances.flatMap(([_key, instance]) => {
      if (instance.viewToObjectCols.length !== 16) {
        throw new Error("Incorrect array size for viewToObjectCols");
      }
      return instance.viewToObjectCols;
    })
  );
  const lodScales = new Float32Array(
    keyInstances.map(([_key, instance]) => instance.lodScale)
  );
  new Float32Array(
    keyInstances.map(([_key, instance]) => instance.outsideFoveate)
  );
  const behindFoveates = new Float32Array(
    keyInstances.map(([_key, instance]) => instance.behindFoveate)
  );
  const coneFov0s = new Float32Array(
    keyInstances.map(([_key, instance]) => instance.coneFov0)
  );
  const coneFovs = new Float32Array(
    keyInstances.map(([_key, instance]) => instance.coneFov)
  );
  const coneFoveates = new Float32Array(
    keyInstances.map(([_key, instance]) => instance.coneFoveate)
  );
  const result = new_traverse_lod_trees(
    maxSplats,
    pixelScaleLimit,
    lastPixelLimit,
    lodIds,
    rootPages,
    viewToObjects,
    lodScales,
    behindFoveates,
    coneFoveates,
    coneFov0s,
    coneFovs
  );
  const { instanceIndices, chunks, pixelLimit } = result;
  const indices = keyInstances.reduce(
    (indices2, [key, _instance], index) => {
      indices2[key] = instanceIndices[index];
      return indices2;
    },
    {}
  );
  return {
    keyIndices: indices,
    // chunks: chunks.map(([instIndex, chunk]) => [keyInstances[instIndex][0], chunk]),
    chunks,
    pixelLimit
  };
}
function getLodTreeLevel({
  lodId,
  level
}) {
  return get_lod_tree_level(lodId, level);
}
function getTransferable(ctx) {
  const buffers = [];
  const seen = /* @__PURE__ */ new Set();
  function traverse(obj) {
    if (obj && typeof obj === "object" && !seen.has(obj)) {
      seen.add(obj);
      if (obj instanceof ArrayBuffer) {
        buffers.push(obj);
      } else if (obj instanceof ReadableStream || obj instanceof WritableStream) {
        buffers.push(obj);
      } else if (ArrayBuffer.isView(obj)) {
        buffers.push(obj.buffer);
      } else if (Array.isArray(obj)) {
        obj.forEach(traverse);
      } else {
        Object.values(obj).forEach(traverse);
      }
    }
  }
  traverse(ctx);
  return buffers;
}
async function initialize() {
  const pending = [];
  const bufferMessage = (event) => {
    pending.push(event);
  };
  self.addEventListener("message", bufferMessage);
  await __wbg_init();
  self.removeEventListener("message", bufferMessage);
  self.addEventListener("message", onMessage);
  for (const event of pending) {
    onMessage(event);
  }
  pending.length = 0;
}
initialize().catch(console.error);
//# sourceMappingURL=spark.worker.js.map
