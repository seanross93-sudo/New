import http from "node:http";

/** Speaks the Messages streaming format. Each request consumes one scripted turn. */
export async function fakeClaude() {
  const requests = [];
  const script = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    requests.push(JSON.parse(body));
    const turn = script.shift() ?? { status: 500 };
    if (turn.status) {
      res.writeHead(turn.status, { "content-type": "application/json", "x-should-retry": "false" });
      return res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "scripted failure" } }));
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    ev("message_start", { message: { id: "msg_1", type: "message", role: "assistant", model: "fake", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    turn.content.forEach((b, index) => {
      if (b.type === "text") {
        ev("content_block_start", { index, content_block: { type: "text", text: "" } });
        for (const text of b.text.match(/.{1,12}/gs)) ev("content_block_delta", { index, delta: { type: "text_delta", text } });
      } else if (b.type === "thinking") {
        ev("content_block_start", { index, content_block: { type: "thinking", thinking: "", signature: "" } });
        ev("content_block_delta", { index, delta: { type: "signature_delta", signature: b.signature } });
      } else {
        ev("content_block_start", { index, content_block: { type: "tool_use", id: b.id, name: b.name, input: {} } });
        ev("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: b.raw ?? JSON.stringify(b.input) } });
      }
      ev("content_block_stop", { index });
    });
    ev("message_delta", { delta: { stop_reason: turn.stop, stop_sequence: null }, usage: { output_tokens: 5 } });
    ev("message_stop", {});
    res.end();
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return { requests, script, url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } };
}
export const say = (text) => ({ stop: "end_turn", content: [{ type: "text", text }] });
export const use = (...calls) => ({ stop: "tool_use", content: calls.map(([name, input], i) => ({ type: "tool_use", id: `toolu_${name}_${i}`, name, input })) });
