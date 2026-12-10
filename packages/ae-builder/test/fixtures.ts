import { crc32, deflateSync } from "node:zlib";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { request, pair, authJson, newTransferId, beginBody, type Harness } from "../../companion/test/helpers.ts";
import { IR_MAJOR, IR_MINOR, type IrDocument } from "../../ir/src/index.ts";

export function makePng(width: number, height: number, rgba: [number, number, number, number] = [255, 0, 0, 255]): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => rgba).flat())]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

export function sampleIr(overrides: Partial<IrDocument["nodes"][number]> = {}, frame = { nodeId: "1:2", name: "Frame 1", width: 400, height: 300 }): IrDocument {
  return {
    irVersion: { major: IR_MAJOR, minor: IR_MINOR },
    frame,
    nodes: [
      {
        id: "1:3",
        name: "Rectangle 2",
        type: "RECTANGLE",
        x: 40.5,
        y: 25,
        width: 120.25,
        height: 60,
        rotation: 0,
        opacity: 1,
        fill: { r: 0.2, g: 0.4, b: 0.8, a: 1 },
        asset: { fileId: "n1", x: 40.5, y: 25, width: 121, height: 60 },
        ...overrides,
      },
    ],
  };
}

/** Run the REAL companion protocol to produce a committed transfer folder; returns its path. */
export async function commitTransfer(h: Harness, ir: IrDocument, png: Buffer = makePng(121, 60)): Promise<{ id: string; dir: string }> {
  const token = await pair(h, "plugin");
  const id = newTransferId();
  const irBuf = Buffer.from(JSON.stringify(ir));
  const files = [
    { id: "ir", path: "ir/main.json", mime: "application/json", data: irBuf },
    { id: "n1", path: "assets/n1.png", mime: "image/png", data: png },
  ];
  const body = beginBody(id, files);
  (body["frame"] as any) = ir.frame;
  const b = await request(h.port, { method: "POST", path: "/v1/transfers", headers: authJson(token), body: JSON.stringify(body) });
  if (b.status !== 201) throw new Error(`begin failed: ${b.raw}`);
  for (const f of files) {
    const r = await request(h.port, { method: "PUT", path: `/v1/transfers/${id}/files/${f.id}`, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream" }, body: f.data });
    if (r.status !== 200) throw new Error(`put failed: ${r.raw}`);
  }
  const c = await request(h.port, { method: "POST", path: `/v1/transfers/${id}/commit`, headers: { Authorization: `Bearer ${token}` } });
  if (c.status !== 200) throw new Error(`commit failed: ${c.raw}`);
  return { id, dir: join(h.dir, "transfers", id).replace(/\\/g, "/") };
}

export function readJson(path: string): any {
  return JSON.parse(readFileSync(path, "utf8"));
}
export const has = (p: string): boolean => existsSync(p);
