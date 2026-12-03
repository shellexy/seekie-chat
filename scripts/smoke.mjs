import { _electron as electron } from 'playwright';
import { createServer as createViteServer } from 'vite';
import electronPath from 'electron';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const directory = mkdtempSync(join(tmpdir(), 'seekie-smoke-'));
const calls = []; let lastAuthorization = '';
const server = createServer(async (req, res) => {
  let body = ''; for await (const chunk of req) body += chunk;
  if (req.method === 'GET') { lastAuthorization = req.headers.authorization || '';  res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(req.url.startsWith('/v1beta/models') ? { models: [{ name: 'models/fixture-model', supportedGenerationMethods: ['generateContent'] }] } : { data: [
      { id: 'fixture-model' },
      // A service that describes its models, in the shape DeepSeek documents.
      { id: 'gpt-4o', name: 'GPT-4o', context_window: 128_000, max_output_tokens: 16_384, input_modalities: ['text', 'image'], output_modalities: ['text'], effort: { supported_levels: ['low', 'medium', 'high'], default_level: 'high' } },
      { id: 'deepseek-flash' }
    ] })); return; }
  const data = JSON.parse(body); calls.push({ path: req.url, data });
  const title = (data.instructions || data.system || data.systemInstruction?.parts?.[0]?.text || data.messages?.[0]?.content || '').includes('生成简短标题');
  const compression = (data.instructions || data.system || data.systemInstruction?.parts?.[0]?.text || data.messages?.[0]?.content || '').includes('压缩为');
  const text = title ? '桌面聊天客户端设计' : compression ? '目标：实现 Linux 聊天客户端。保留分支上下文，使用 Electron。' : `这是本地模拟 API 的回答 ${calls.filter(c => !JSON.stringify(c.data).includes('生成简短标题')).length}。\n\n## 实现思路\n\n先完成三栏布局，再连接模型。每个分支只发送自己的上下文。\n\n- **Electron** 提供桌面窗口\n- SQLite 保存对话与分支\n\n\`\`\`ts\nconst branch = createBranch(answer);\n\`\`\``;
  if (title) await new Promise(r => setTimeout(r, 250));
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  const send = data => res.write(`data: ${JSON.stringify(data)}\n\n`);
  // Responses 协议的服务（DeepSeek 就是这样）每帧先写一行 event: 再写 data:，解析器要能跳过
  // 前者，所以这一支按真实格式发。
  const sendEvent = data => res.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
  if (req.url === '/v1/chat/completions') {
    // 模型可以先请求工具再给正文；工具调用是模型的第一个输出。用本地 datetime，不需要网络。
    const wantsToolFirst = JSON.stringify(data.messages).includes('先问时间') && !JSON.stringify(data.messages).includes('"role":"tool"');
    if (wantsToolFirst) {
      send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'clock-1', type: 'function', function: { name: 'datetime', arguments: '{}' } }] } }] });
      send({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] });
    } else {
      // 工具优先那个场景第二轮不出推理：否则推理会先于正文落下计时，看不出工具调用算不算输出。
      const toolScenario = JSON.stringify(data.messages).includes('先问时间');
      if (!toolScenario) send({ choices: [{ delta: { reasoning_content: title || compression ? '' : '先检查需求，再选择实施步骤。' } }] });
      await new Promise(r => setTimeout(r, 30));
      const pieces = text.match(/.{1,22}|\n/g);
      for (const [index, part] of pieces.entries()) {
        send({ choices: [{ delta: { content: part } }] });
        // Pause after the first piece so the 80ms broadcast happens while the answer is still running:
        // that is what makes the incremental patch observable in the smoke.
        await new Promise(r => setTimeout(r, index === 0 && !title && !compression ? 200 : 2));
      }
      send({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 120, completion_tokens: 60, prompt_tokens_details: { cached_tokens: 30 } } });
    }
  } else if (req.url === '/v1/responses') {
    // 两种思维链事件名都要覆盖：OpenAI 发 reasoning_summary_text.delta（摘要），DeepSeek 的
    // Responses 接口发 reasoning_text.delta（思维链原文）。
    sendEvent({ type: 'response.reasoning_summary_text.delta', delta: '推理摘要来自模拟服务。' });
    sendEvent({ type: 'response.reasoning_text.delta', delta: '思维链原文。' });
    sendEvent({ type: 'response.web_search_call.in_progress', item_id: 'search-1' });
    sendEvent({ type: 'response.web_search_call.completed', item_id: 'search-1' });
    sendEvent({ type: 'response.output_text.delta', delta: text });
    sendEvent({ type: 'response.completed', response: { output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text, annotations: [{ type: 'url_citation', title: 'Electron documentation', url: 'https://www.electronjs.org/docs' }] }] }], usage: { input_tokens: 120, output_tokens: 60, input_tokens_details: { cached_tokens: 30 } } } });
  } else if (req.url.startsWith('/v1beta/models/')) {
    send({ candidates: [{ index: 0, content: { role: 'model', parts: [{ text: 'Gemini 模拟思考摘要。', thought: true }] } }] });
    send({ candidates: [{ index: 0, content: { role: 'model', parts: [{ text, thoughtSignature: 'fixture-signature' }] }, finishReason: 'STOP', ...(data.tools?.some(t => t.googleSearch) ? { groundingMetadata: { webSearchQueries: ['Electron docs'], groundingChunks: [{ web: { title: 'Electron', uri: 'https://www.electronjs.org/docs' } }] } } : {}) }], usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 60, thoughtsTokenCount: 12, cachedContentTokenCount: 30 } });
  } else {
    send({ type: 'message_start', message: { usage: { input_tokens: 80, cache_read_input_tokens: 30, cache_creation_input_tokens: 10 } } });
    send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
    send({ type: 'message_delta', usage: { output_tokens: 60 } }); send({ type: 'message_stop' });
  }
  res.end();
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
const env = { ...process.env, SEEKIE_DATA_DIR: directory }; delete env.ELECTRON_RUN_AS_NODE; delete env.SEEKIE_DEV_URL;
let vite; if (process.argv.includes('--dev')) { vite = await createViteServer(); await vite.listen(); env.SEEKIE_DEV_URL = 'http://127.0.0.1:5173'; }
// IPC predicates are asynchronous; poll in Node and await each result explicitly.
// Playwright's waitForFunction treats a returned Promise as truthy before it resolves.
async function waitFor(page, predicate, arg, { timeout = 10000 } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await page.evaluate(predicate, arg)) return;
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  throw new Error('等待桌面应用状态超时');
}
// The model selector is a drawn listbox rather than a native select, so choosing a model means
// opening it and clicking a row. The option reads "name | connection", so match on the model name
// only; .first() because a favourited model is listed in more than one section.
async function pickModel(page, name) {
  await page.getByRole('button', { name: '聊天模型' }).first().click();
  await page.locator('.model-select-popover').waitFor();
  await page.locator('.model-select-popover').getByRole('option', { name }).first().click();
  await page.locator('.model-select-popover').waitFor({ state: 'hidden' });
}
// Switching a settings section saves the pending edits first, so the section only changes once
// the write is done; waiting for the content keeps the following steps from racing that write.
async function openSettingsTab(page, name, id) {
  await page.locator('.settings-nav').getByRole('button', { name }).click();
  await waitFor(page, expected => !!document.querySelector(`.settings-content.${expected}`), id);
}
// 一键添加免费体验模型的用例会把连接写进数据；后面的阶段要从"还没有任何连接"开始，先复原再继续。
async function resetConnections(page) {
  await page.evaluate(async () => {
    const state = await window.seekie.load();
    state.settings.connections = []; state.settings.models = []; state.settings.defaultModel = '';
    await window.seekie.save(state); window.dispatchEvent(new Event('seekie-reload'));
  });
}
async function lengthenActiveHistory(page) {
  return await page.evaluate(async () => {
    const state = await window.seekie.load();
    const conversation = state.conversations.find(c => c.id === state.selectedId);
    const branch = conversation.branches.find(b => b.id === conversation.activeBranchId);
    const messages = new Map(conversation.messages.map(message => [message.id, message]));
    const originalLeaf = branch.leafId;
    const path = []; let id = branch.leafId;
    while (id) { const message = messages.get(id); path.unshift(message); id = message.parentId; }
    const longText = role => `${role === 'user' ? '用户设定：' : '助手整理：'}${'角色名、世界规则、关系与当前剧情。'.repeat(1600)}`;
    const model = state.settings.models.find(m => m.id === branch.config.modelId);
    const protocol = state.settings.connections.find(c => c.id === model?.connectionId)?.protocol;
    for (const message of path) message.text = longText(message.role);
    let userTurns = path.filter(message => message.role === 'user').length;
    const additionalTurns = Math.max(2, 4 - userTurns);
    for (let turn = 0; turn < additionalTurns; turn++) {
      const user = { id: crypto.randomUUID(), parentId: branch.leafId, role: 'user', text: longText('user'), reasoning: '', attachments: [], tools: [], sources: [], status: 'complete', created: Date.now() };
      const answer = { id: crypto.randomUUID(), parentId: user.id, role: 'assistant', text: longText('assistant'), reasoning: '', attachments: [], tools: [], sources: [], status: 'complete', modelId: branch.config.modelId, usage: { input: 120, output: protocol === 'gemini' ? 72 : 60, cachedInput: 30, elapsedMs: 1000, firstTokenMs: 100 }, created: Date.now() };
      conversation.messages.push(user, answer); branch.leafId = answer.id; userTurns++;
    }
    await window.seekie.save(state); window.dispatchEvent(new Event('seekie-reload'));
    const persisted = await window.seekie.load(), persistedConversation = persisted.conversations.find(c => c.id === state.selectedId), persistedBranch = persistedConversation.branches.find(b => b.id === branch.id);
    const persistedMessages = new Map(persistedConversation.messages.map(message => [message.id, message])); let persistedTurns = 0, persistedId = persistedBranch.leafId;
    while (persistedId) { const message = persistedMessages.get(persistedId); if (message.role === 'user') persistedTurns++; persistedId = message.parentId; }
    return { selectedId: state.selectedId, conversationId: conversation.id, branchId: branch.id, originalLeaf, userTurns, persistedTurns, leafId: branch.leafId, persistedLeaf: persistedBranch.leafId };
  });
}
async function assertUsageDetails(page, output = 60) {
  const answer = page.locator('.message.assistant').last();
  const id = await answer.getAttribute('data-id');
  const message = await page.evaluate(async id => (await window.seekie.load()).conversations.flatMap(c => c.messages).find(m => m.id === id), id);
  assert.equal(message.usage.input, 120); assert.equal(message.usage.output, output); assert.equal(message.usage.cachedInput, 30);
  assert.ok(message.usage.elapsedMs > 0); assert.ok(message.usage.firstTokenMs >= 0 && message.usage.firstTokenMs <= message.usage.elapsedMs);
  // Model, connection, time and usage now share one control and one popover.
  const trigger = answer.getByRole('button', { name: /^查看回答详情：/ });
  assert.match(await trigger.innerText(), /^.+·\d{4}-\d{2}-\d{2} \d{2}:\d{2} · [\d,]+ 输入 · [\d,]+ 输出$/);
  const tooltip = page.getByRole('tooltip');
  // 期望值先算好：悬浮层会被任何一次滚动关掉，读的时候不能夹在中间做耗时的 IPC。
  const expected = await page.evaluate(async id => {
    const s = await window.seekie.load(), m = s.conversations.flatMap(c => c.messages).find(x => x.id === id);
    const model = s.settings.models.find(x => x.id === m?.modelId);
    return {
      effort: model?.reasoning === 'effort' ? (m?.config?.effort || '') : '',
      role: s.settings.promptPresets.find(p => p.content === m?.config?.system)?.name || ''
    };
  }, id);
  // The popover opens on a short hover delay; retry once in case the pointer entered mid-render.
  await trigger.hover();
  try { await tooltip.waitFor({ timeout: 2000 }); } catch { await trigger.hover(); await tooltip.waitFor(); }
  // 一次读齐：两次读取之间弹层可能被滚动关掉。
  // innerText 而非 textContent：后者把相邻的 p 直接拼在一起、不留换行。
  const meta = await tooltip.evaluate(el => ({ block: el.querySelector('.answer-meta-block')?.innerText || '', lines: [...el.querySelectorAll('.answer-meta-block p')].map(p => p.innerText || '') }));
  const metaBlock = meta.block;
  assert.match(metaBlock, /模拟 .+\s+本地模拟 .+[\s\S]*\d{4}-\d{2}-\d{2} \d{2}:\d{2}/, '详情块应有模型名、连接名与时间');
  // 连接名之后补上这条回答自己的思考等级与角色预设名。两项都按这条回答记下的东西算：思考
  // 等级只有按等级配置的模型才有，角色预设名按提示词内容匹配，都认不出就不显示。
  if (expected.effort) { assert.match(metaBlock, new RegExp(`思考等级：${expected.effort}`), '详情块应显示这条回答用的思考等级'); assert.ok(metaBlock.indexOf('思考等级') > metaBlock.indexOf('本地模拟'), '思考等级应排在连接名之后'); }
  else assert.doesNotMatch(metaBlock, /思考等级：/, '不用思考等级的模型不应显示思考等级');
  if (expected.role) { assert.match(metaBlock, new RegExp(`角色预设：${expected.role}`), '详情块应显示这条回答用的角色预设名'); assert.ok(metaBlock.indexOf('角色预设') > metaBlock.indexOf('思考等级') || !expected.effort, '角色预设名应排在思考等级之后'); }
  else assert.doesNotMatch(metaBlock, /角色预设：/, '自定义提示词不应显示角色预设名');
  if (expected.effort && expected.role) {
    // 思考等级与角色预设名排在同一行。
    assert.equal(meta.lines.filter(line => line.includes('思考等级') && line.includes('角色预设')).length, 1, `思考等级与角色预设名应在同一行，实际分行：${JSON.stringify(meta.lines)}`);
  }
  const hasTools = (message.tools || []).some(tool => tool.output);
  const baseDts = ['输入：','输入（缓存）：'];
  const tailDts = ['输出：','总耗时：','端对端速度：','生成速度：','首 Token 生成时间：'];
  assert.deepEqual(await tooltip.locator('dt').allTextContents(), hasTools ? [...baseDts, '输入（工具结果）：', ...tailDts] : [...baseDts, ...tailDts]);
  const values = await tooltip.locator('dd').allTextContents();
  // 工具结果行会把输出之后的所有 dd 往后挪一位。
  const offset = hasTools ? 1 : 0;
  assert.deepEqual(values.slice(0, 2), ['120 token','30 token']);
  if (hasTools) assert.ok(/\d[\d,]* token/.test(values[2]), '工具结果行应是 token 数');
  assert.equal(values[2 + offset], `${output} token`);
  assert.equal(values[3 + offset], `${(message.usage.elapsedMs / 1000).toFixed(2)} s`);
  assert.equal(values[4 + offset], `${(output / ((message.usage.generationMs ?? message.usage.elapsedMs) / 1000)).toFixed(1)} tps`, '端对端速度按输出 ÷ 生成耗时');
  // 生成速度扣掉的是模型第一个输出之前的等待；推理也算输出，所以不能扣首字耗时。
  const generationMs = message.usage.generationMs ?? message.usage.elapsedMs;
  const firstOutput = message.usage.firstOutputMs ?? message.usage.firstTokenMs;
  const generationOnly = generationMs - firstOutput;
  assert.equal(values[5 + offset], generationOnly > 0 ? `${(output / (generationOnly / 1000)).toFixed(1)} tps` : '--', '生成速度应扣除首个输出之前的等待');
  assert.equal(values[6 + offset], `${(firstOutput / 1000).toFixed(2)} s`, '首 Token 生成时间应是模型开始出 token 的时刻');
  // 模型先思考时，"首个输出"应早于"正文首字"——两者不是一回事，生成速度用的是前者。
  if (message.reasoning) assert.ok(message.usage.firstOutputMs < message.usage.firstTokenMs, `首个输出应早于正文首字，实际 ${message.usage.firstOutputMs} vs ${message.usage.firstTokenMs}`);
  const box = await tooltip.boundingBox();
  assert.ok(await page.evaluate(box => box.x >= 0 && box.y >= 0 && box.x + box.width <= innerWidth && box.y + box.height <= innerHeight, box), 'tooltip fits inside window');
  await page.mouse.move(5, 5); await tooltip.waitFor({ state: 'hidden' });
  await trigger.click(); await page.mouse.move(5, 5); await page.waitForTimeout(200); await tooltip.waitFor();
  await page.screenshot({ path: join(directory, `usage-${output}.png`) });
  await page.keyboard.press('Escape'); await tooltip.waitFor({ state: 'hidden' });
  await trigger.click(); await tooltip.waitFor(); await page.getByLabel('消息输入').click(); await tooltip.waitFor({ state: 'hidden' });
  await trigger.focus(); await tooltip.waitFor(); await page.keyboard.press('Escape'); await tooltip.waitFor({ state: 'hidden' });
}
let desktop;
const logs = [];
// 删除角色、重置预设角色等操作会先弹确认框；测试要能分别验证"确认"与"取消"两条路。
let acceptDialogs = true;
async function launch() {
  console.log('stage: launch');
  desktop = await electron.launch({ executablePath: electronPath, args: ['.'], cwd: process.cwd(), env, timeout: 30000 });
  const page = await desktop.firstWindow(); page.on('pageerror', e => logs.push(e.message));
  // 只有角色相关的确认框和删掉整条会话那句（单条与批量都带着「及其全部分支」）放行，其余（删除连接、
  // 删除分支）保持 Playwright 原先的默认拒绝，免得把测试没打算执行的破坏性操作放行。
  page.on('dialog', dialog => { if (acceptDialogs && /角色|删除.*及其全部分支/.test(dialog.message())) void dialog.accept(); else void dialog.dismiss(); });
  await page.locator('.window-controls').waitFor(); return page;
}
try {
  let page = await launch();
  // Records the wire while answers stream: the main process must send patches (one message) rather
  // than a full state, and the revisions must increase.
  await page.evaluate(() => { window.__patches = []; window.seekie.onEvent(event => { if (event.patch) window.__patches.push({ revision: event.patch.message.streamRevision, length: event.patch.message.text.length }); }); });
  const windowControls = page.getByRole('toolbar', { name: '窗口控件' });
  assert.equal(await windowControls.getByRole('button').count(), 3);
  const chatControlBounds = await windowControls.boundingBox();
  const viewportWidth = await page.evaluate(() => innerWidth);
  assert.equal(chatControlBounds.y, 0);
  assert.ok(Math.abs(chatControlBounds.x + chatControlBounds.width - viewportWidth) < 1);
  const sizeBeforeMaximize = await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize());
  await windowControls.getByRole('button', { name: '最大化窗口' }).click();
  await waitFor(page, async () => window.seekie.isWindowMaximized());
  await windowControls.getByRole('button', { name: '还原窗口' }).click();
  await waitFor(page, async () => !(await window.seekie.isWindowMaximized()));
  // 还原是带动画的：等窗口真的回到原来的尺寸，否则后面读到的可能是显示器的全屏高度。
  // 判定必须在 Node 侧做——page.evaluate 里拿不到 desktop 这个句柄。
  for (let i = 0; i < 60; i++) {
    const current = await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize());
    if (current[0] === sizeBeforeMaximize[0] && current[1] === sizeBeforeMaximize[1]) break;
    await page.waitForTimeout(100);
  }
  assert.equal(await page.locator('.window-titlebar').count(), 0);
  assert.equal(await page.locator('.chat-header').evaluate(el => el.getBoundingClientRect().top), 0);
  const titleRows = await page.evaluate(() => ({ sidebar: document.querySelector('.sidebar-top')?.getBoundingClientRect().height, chat: document.querySelector('.chat-header')?.getBoundingClientRect().height, controls: document.querySelector('.window-controls')?.getBoundingClientRect().height }));
  assert.equal(titleRows.sidebar, titleRows.controls, '对话列表顶栏与窗口控件等高');
  assert.equal(titleRows.chat, titleRows.controls, '聊天顶栏与窗口控件等高');
  // 侧栏顶栏按设计不显示图标（.brand-mark 未渲染），新建对话页才用线稿图标。
  assert.equal(await page.locator('.brand-mark').count(), 0, '侧栏顶栏不显示图标');
  const welcome = page.locator('.welcome-icon');
  if (await welcome.count()) {
    assert.match(await welcome.evaluate(el => el.style.getPropertyValue('--welcome-mask')), /welcome-icon-[^)]*\.png/, '线稿应是 Vite 打包后的哈希资源');
    assert.equal(await welcome.evaluate(el => el.getBoundingClientRect().width), 128);
    // 线稿的颜色必须与所在背景分得开：白底转透明后只剩线条，配色一旦选成和底色接近就会
    // 整个消失。accent 是主题无关的品牌蓝，两种主题下都要达到图形元素的 3:1。
    const contrast = (a, b) => {
      const lum = color => { const [r, g, bl] = color.match(/[\d.]+/g).map(Number); const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(bl); };
      const l1 = lum(a), l2 = lum(b);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const previousTheme = await page.evaluate(() => document.documentElement.dataset.theme);
    for (const theme of ['light', 'dark']) {
      const colors = await page.evaluate(async t => {
        document.documentElement.dataset.theme = t;
        const el = document.querySelector('.welcome-icon');
        return { ink: getComputedStyle(el).backgroundColor, bg: getComputedStyle(document.body).backgroundColor };
      }, theme);
      const ratio = contrast(colors.ink, colors.bg);
      assert.ok(ratio >= 3, `${theme} 主题下线稿与背景的对比度不应低于 3:1，实际 ${ratio.toFixed(2)}:1（墨色 ${colors.ink} 背景 ${colors.bg}）`);
    }
    await page.evaluate(t => { document.documentElement.dataset.theme = t; }, previousTheme);
  }
  assert.equal(await page.locator('.local-note').count(), 0, '隐藏侧栏底部本地保存提示');
  assert.equal(await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize()[1]), 720);
  console.log('stage: free model');
  // 欢迎页的一键添加：不需要自己的 API Key 就能开始聊。
  assert.equal(await page.locator('.welcome .text-link').count(), 1, '欢迎页应提供一键添加免费模型的入口');
  await page.locator('.welcome .text-link').click();
  await waitFor(page, async () => (await window.seekie.load()).settings.models.some(m => m.model === 'kilo-auto/free'));
  const freeModel = await page.evaluate(async () => {
    const state = await window.seekie.load(), model = state.settings.models.find(m => m.model === 'kilo-auto/free'), connection = state.settings.connections.find(c => c.id === model.connectionId);
    return { name: connection.name, protocol: connection.protocol, baseUrl: connection.baseUrl, apiKey: connection.apiKey, label: model.name, contextWindow: model.contextWindow, maxOutput: model.maxOutput, vision: model.vision, tools: model.tools, reasoning: model.reasoning, defaultEffort: model.defaultEffort, isDefault: state.settings.defaultModel === model.id };
  });
  assert.deepEqual(freeModel, {
    name: 'OpenRouter·Kilo', protocol: 'chat', baseUrl: 'https://api.kilo.ai/api/openrouter', apiKey: '••••••••',
    label: 'Auto Free', contextWindow: 256_000, maxOutput: 65_536, vision: true, tools: true,
    reasoning: 'effort', defaultEffort: 'low', isDefault: true
  }, '一键添加应写入约定的连接与模型');
  // 免费模型不能当日常主力，提示里要把限制和替代方案说出来。
  const freeNotice = page.locator('.toast', { hasText: '免费体验模型有使用量限制' });
  await freeNotice.waitFor();
  assert.ok((await freeNotice.innerText()).includes('日常使用建议添加 DeepSeek 等 API'), '提示还应建议日常改用 DeepSeek 等 API');
  await resetConnections(page);
  console.log('stage: connection presets');
  await page.getByRole('button', { name: /^设置/ }).click();
  const settingsControls = page.getByRole('toolbar', { name: '窗口控件' });
  assert.equal(await settingsControls.count(), 1);
  const settingsControlBounds = await settingsControls.boundingBox();
  const settingsViewportWidth = await page.evaluate(() => innerWidth);
  assert.equal(settingsControlBounds.y, 0);
  assert.ok(Math.abs(settingsControlBounds.x + settingsControlBounds.width - settingsViewportWidth) < 1);
  // 设置页的空状态也提供同一个入口；点完再复原，后面的阶段从零开始配预设。
  assert.equal(await page.locator('.empty-card .text-link').count(), 1, '没有连接时设置页也应提供一键添加入口');
  await page.locator('.empty-card .text-link').click();
  await waitFor(page, async () => (await window.seekie.load()).settings.connections.some(c => c.name === 'OpenRouter·Kilo'));
  assert.equal(await page.locator('.connection-tabs button').count(), 1, '一键添加后应出现连接标签');
  assert.equal(await page.getByLabel('连接名称', { exact: true }).inputValue(), 'OpenRouter·Kilo');
  await page.getByTitle('返回聊天', { exact: true }).click();
  await page.locator('.settings-page').waitFor({ state: 'hidden' });
  await resetConnections(page);
  await page.getByRole('button', { name: /^设置/ }).click();
  // 关于页：程序自己的信息居中显示，运行版本取自主进程，不能是写死的占位符。
  const runtime = await desktop.evaluate(({ app }) => ({ app: app.getVersion(), chromium: process.versions.chrome, electron: process.versions.electron, node: process.versions.node }));
  await openSettingsTab(page, '关于', 'about');
  assert.equal(await page.locator('.about-name').innerText(), 'Seekie Chat');
  assert.equal(await page.locator('.about-logo').getAttribute('width'), '96', '关于页应显示图标');
  assert.match(await page.locator('.about-home').innerText(), /^https:\/\/github\.com\/shellexy\/seekie-chat$/, '关于页应显示主页地址');
  assert.equal(await page.locator('.about-version').innerText(), `版本 ${runtime.app}`);
  assert.equal(await page.locator('.about-license').innerText(), '基于 MIT License 开源');
  assert.equal(await page.locator('.about-disclaimer').innerText(), 'Seekie Chat 是非官方的第三方客户端，与 DeepSeek 官方无隶属关系。');
  assert.deepEqual(await page.locator('.about-runtime dd').allTextContents(), [runtime.chromium, runtime.electron, runtime.node], '应显示 Chromium / Electron / Node.js 的真实版本');
  // 与其余设置页同一条左对齐内容列，整块靠上。padding 由后置覆盖块决定（styles.css 尾部
  // 的 .settings-content），这里读计算值而不是写死数字。
  const aboutLayout = await page.evaluate(() => {
    const content = document.querySelector('.settings-content.about');
    const box = content.getBoundingClientRect();
    const logo = document.querySelector('.about-logo').getBoundingClientRect();
    const block = document.querySelector('.about-page').getBoundingClientRect();
    return { offsetX: logo.left - box.left, paddingLeft: parseFloat(getComputedStyle(content).paddingLeft), top: logo.top - box.top, height: box.height, blockCenter: (block.top + block.bottom) / 2 - box.top };
  });
  assert.ok(Math.abs(aboutLayout.offsetX - aboutLayout.paddingLeft) < 1, `关于页内容应左对齐（与其余设置页同一条内容列），实际距左 ${aboutLayout.offsetX}px、内容区 padding ${aboutLayout.paddingLeft}px`);
  assert.ok(aboutLayout.top > 0, `内容不应贴着顶边，实际 ${aboutLayout.top}px`);
  assert.ok(aboutLayout.blockCenter < aboutLayout.height * 0.5, `内容应位于中上方，实际中心在 ${Math.round(aboutLayout.blockCenter)}px / ${Math.round(aboutLayout.height)}px`);
  await page.screenshot({ path: join(directory, 'about.png') });
  await openSettingsTab(page, '模型服务', 'connections');
  // “DeepSeek” 排在最前且使用 OpenAI 兼容协议；只有 Anthropic 预设才带原生搜索。
  assert.equal(await page.locator('.preset-row button').first().innerText(), 'DeepSeek');
  assert.deepEqual(await page.locator('.preset-row button').allTextContents(), ['DeepSeek', 'DeepSeek·Anthropic', 'OpenAI', 'OpenRouter', 'Anthropic', 'Gemini', 'Ollama', 'Ollama Cloud', '自定义兼容服务']);
  for (const theme of ['light', 'dark', 'system']) {
    assert.equal(await page.evaluate(theme => { document.documentElement.dataset.theme = theme; return getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(); }, theme), '#3c64fe');
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await page.locator('.preset-row').getByRole('button', { name: 'DeepSeek', exact: true }).click();
  assert.equal(await page.getByLabel('连接名称', { exact: true }).inputValue(), 'DeepSeek');
  // 禁用开关：可逆、无确认，停用后标签变淡带点，模型不再出现在选择器里。
  const deepseekTab = page.locator('.connection-tabs button', { hasText: 'DeepSeek' });
  assert.equal(await page.getByRole('button', { name: '禁用连接' }).count(), 1, '删除按钮右侧应有禁用开关');
  await page.getByRole('button', { name: '禁用连接' }).click();
  assert.equal(await page.locator('.connection-tabs button.stopped', { hasText: 'DeepSeek' }).count(), 1, '停用的连接标签应变淡并带点');
  assert.equal(await deepseekTab.getAttribute('title'), 'DeepSeek（已禁用）');
  assert.equal(await page.locator('.stopped-dot').count(), 1);
  assert.equal(await page.getByRole('button', { name: '启用连接' }).count(), 1, '停用后按钮应变为启用');
  await page.getByRole('button', { name: '启用连接' }).click();
  assert.equal(await page.locator('.connection-tabs button.stopped').count(), 0, '重新启用后不应再有停用标记');
  assert.equal(await page.getByLabel('连接名称', { exact: true }).evaluate(el => getComputedStyle(el.parentElement).display), 'grid', '连接名称与输入框并排');
  assert.equal(await page.getByLabel(/^接口协议/).evaluate(el => getComputedStyle(el.parentElement).display), 'grid', '接口协议标签与选项并排');
  assert.equal(await page.getByLabel(/^接口协议/).inputValue(), 'chat', 'DeepSeek 预设默认走 OpenAI 兼容协议');
  assert.equal(await page.getByLabel(/^Base URL/).inputValue(), 'https://api.deepseek.com/');
  assert.equal(await page.getByLabel('展示名称', { exact: true }).inputValue(), 'DeepSeek-Flash', '自动添加的模型展示名用 DeepSeek-Flash');
  assert.equal(await page.getByLabel('模型 ID', { exact: true }).inputValue(), 'deepseek-flash', '模型 ID 仍是服务端的 deepseek-flash');
  // 与服务端 /models 报告的值一致：1048576 / 393216（384K）。
  assert.equal(await page.getByLabel('上下文窗口（token）', { exact: true }).inputValue(), '1048576');
  assert.equal(await page.getByLabel('最大输出（token）', { exact: true }).inputValue(), '393216');
  // Ollama 的 gemma4 只认思考等级：改用思考预算会导致完全不思考，也看不到思考摘要。
  await page.locator('.preset-row').getByRole('button', { name: 'Ollama Cloud', exact: true }).click();
  const gemmaCard = page.locator('.settings-card').filter({ has: page.locator('h3', { hasText: 'gemma4:31b' }) }).last();
  assert.equal(await gemmaCard.getByLabel('展示名称', { exact: true }).inputValue(), 'gemma4:31b');
  // 包裹式 label 会把 select 的选项文本也算进可访问名，所以只能用正则前缀匹配。
  assert.equal(await gemmaCard.getByLabel(/^思考参数/).inputValue(), 'effort', 'gemma4 必须使用思考等级，改成思考预算就不思考了');
  await page.locator('.preset-row').getByRole('button', { name: 'DeepSeek', exact: true }).click();
  assert.equal(await page.getByLabel(/^思考参数/).inputValue(), 'effort');
  for (const name of ['图片输入', '工具调用']) assert.equal(await page.getByLabel(name, { exact: true }).isChecked(), true);
  assert.equal(await page.getByLabel('原生搜索', { exact: true }).isChecked(), false, 'OpenAI 兼容协议不提供服务端原生搜索');
  // Anthropic 预设保留，仍带原生搜索。
  await page.locator('.preset-row').getByRole('button', { name: 'DeepSeek·Anthropic', exact: true }).click();
  assert.equal(await page.getByLabel(/^接口协议/).inputValue(), 'anthropic');
  assert.equal(await page.getByLabel(/^Base URL/).inputValue(), 'https://api.deepseek.com/anthropic');
  assert.equal(await page.getByLabel('原生搜索', { exact: true }).isChecked(), true, 'Anthropic 协议提供服务端原生搜索');
  await page.locator('.preset-row').getByRole('button', { name: 'DeepSeek', exact: true }).click();
  await page.locator('.preset-row').getByRole('button', { name: '自定义兼容服务', exact: true }).click();
  await page.getByLabel('连接名称', { exact: true }).fill('重命名的兼容服务');
  await page.getByRole('button', { name: '手动添加', exact: true }).click();
  assert.equal(await page.getByLabel(/^思考参数/).inputValue(), 'effort');
  assert.equal(await page.getByLabel('上下文窗口（token）', { exact: true }).inputValue(), '1000000');
  assert.equal(await page.getByLabel('最大输出（token）', { exact: true }).inputValue(), '65536');
  await page.getByLabel('模型 ID', { exact: true }).fill('custom-fixture');
  // “GPT 模型自动使用 Responses 协议”只在 OpenAI 兼容协议下出现。
  await page.locator('.preset-row').getByRole('button', { name: 'OpenAI', exact: true }).click();
  assert.equal(await page.getByLabel(/^接口协议/).inputValue(), 'responses', 'OpenAI 预设默认走 Responses 协议');
  assert.equal(await page.getByLabel('GPT 模型自动使用 Responses 协议').count(), 0, 'Responses 协议下不显示该选项');
  await page.locator('.preset-row').getByRole('button', { name: '自定义兼容服务', exact: true }).click();
  assert.equal(await page.getByLabel(/^接口协议/).inputValue(), 'chat');
  const gptOption = page.getByLabel('GPT 模型自动使用 Responses 协议');
  assert.equal(await gptOption.count(), 1, 'OpenAI 兼容协议下应显示该选项');
  assert.equal(await gptOption.isChecked(), true, '默认开启');
  await gptOption.uncheck();
  assert.equal(await gptOption.isChecked(), false, '可以关掉');
  await gptOption.check();
  await page.locator('.preset-row').getByRole('button', { name: 'OpenAI', exact: true }).click();
  await page.getByRole('button', { name: '手动添加', exact: true }).click();
  assert.equal(await page.getByLabel(/^思考参数/).inputValue(), 'effort');
  assert.equal(await page.getByLabel('上下文窗口（token）', { exact: true }).inputValue(), '1000000');
  assert.equal(await page.getByLabel('最大输出（token）', { exact: true }).inputValue(), '65536');
  await page.getByLabel('模型 ID', { exact: true }).fill('responses-fixture');
  await page.getByLabel(/^Base URL/).fill(baseUrl);
  // The fetched list opens in an in-app dialog; models are ticked and added from there.
  // `fetched` means a model-list request was just started: it opens the dialog itself, so waiting for
  // it is both correct and race-free (clicking the reopen button could meet the arriving backdrop).
  const addServerModel = async (id, { fetched = false } = {}) => {
    const dialog = page.getByRole('dialog', { name: '添加服务端模型' });
    if (fetched) await dialog.waitFor({ state: 'visible' });
    else { await page.getByRole('button', { name: '从服务端列表添加模型…' }).click(); await dialog.waitFor({ state: 'visible' }); }
    await page.getByLabel(`选择模型 ${id}`).check();
    await page.getByRole('button', { name: /^添加所选/ }).click();
    await dialog.waitFor({ state: 'hidden' });
  };
  await page.getByRole('button', { name: '测试连接 / 获取模型', exact: true }).click();
  await page.getByRole('dialog', { name: '添加服务端模型' }).waitFor();
  await page.screenshot({ path: join(directory, 'model-picker.png') });
  // The dialog shows what the service described, and the description becomes the new model's defaults.
  const describedRow = page.locator('.model-picker-row', { hasText: 'GPT-4o' });
  const describedFacts = await describedRow.innerText();
  for (const fact of ['上下文 128,000', '输出上限 16,384', '输入 text / image', '输出 text', '思考 low / medium / high（默认 high）']) assert.ok(describedFacts.includes(fact), `对话框应显示「${fact}」，实际：${describedFacts}`);
  assert.match(await page.locator('.model-picker-row', { hasText: 'fixture-model' }).innerText(), /服务端未提供更多信息/);
  // 列表上方的搜索框：按展示名与 ID 都能过滤，并显示匹配数。
  const modelSearch = page.getByLabel('搜索模型', { exact: true });
  assert.equal(await modelSearch.count(), 1, '模型列表上方应有搜索框');
  const allRows = await page.locator('.model-picker-row').count();
  await modelSearch.fill('gpt');
  const gptRows = await page.locator('.model-picker-row').count();
  assert.ok(gptRows > 0 && gptRows < allRows, `搜索应缩小结果范围：${gptRows} / ${allRows}`);
  assert.equal(await page.locator('.model-picker-row', { hasText: 'GPT-4o' }).count(), 1, '按 ID 或展示名都应命中');
  assert.equal(await page.locator('.model-picker-row', { hasText: 'fixture-model' }).count(), 0, '不匹配的模型应被过滤掉');
  assert.match(await page.locator('.model-picker-search').innerText(), new RegExp(`显示 ${gptRows} / ${allRows} 个`), '应显示匹配数');
  await modelSearch.fill('zzz-不存在');
  assert.equal(await page.locator('.model-picker-row').count(), 0);
  assert.match(await page.locator('.model-picker-list').innerText(), /没有匹配的模型/);
  await modelSearch.fill('');
  assert.equal(await page.locator('.model-picker-row').count(), allRows, '清空搜索后应恢复全部');
  // Model cards are ordered by name, so they are addressed by title rather than by position.
  const cardFor = title => page.locator('.settings-card').filter({ has: page.locator('h3', { hasText: title }) }).last();
  for (const [index, id] of ['gpt-4o', 'deepseek-flash'].entries()) {
    await addServerModel(id, { fetched: index === 0 });
    const added = cardFor(id === 'gpt-4o' ? 'GPT-4o' : id);
    assert.equal(await added.getByLabel('图片输入', { exact: true }).isChecked(), true, `${id} should default image input on`);
    assert.equal(await added.getByLabel('工具调用', { exact: true }).isChecked(), true, `${id} should default tool calls on`);
    if (id !== 'gpt-4o') continue;
    assert.equal(await added.getByLabel('模型 ID', { exact: true }).inputValue(), 'gpt-4o');
    assert.equal(await added.getByLabel('上下文窗口（token）', { exact: true }).inputValue(), '128000', '服务端给出的上下文窗口应作为默认值');
    assert.equal(await added.getByLabel('最大输出（token）', { exact: true }).inputValue(), '16384', '服务端给出的输出上限应作为默认值');
    assert.equal(await added.getByLabel('支持的等级（逗号分隔）', { exact: true }).inputValue(), 'low,medium,high');
    assert.match(await added.innerText(), /切换到此模型时默认使用 high/, '服务端的 default_level 应被记住并用于该模型的默认档位');
  }
  await addServerModel('fixture-model');
  // 浮动提示水平居中、垂直方向比正中略低72px（正中会压住正在读的对话内容）。
  const toastLayout = await page.locator('.toast').evaluate(el => { const r = el.getBoundingClientRect(); return { xOffset: (r.left + r.right) / 2 - window.innerWidth / 2, yOffset: (r.top + r.bottom) / 2 - window.innerHeight / 2 }; });
  assert.ok(Math.abs(toastLayout.xOffset) < 1); assert.ok(Math.abs(toastLayout.yOffset - 72) < 1);
  await page.screenshot({ path: join(directory, 'center-toast.png') });
  // 已经添加过的行仍要显示服务端给出的信息，只是前面多一个"已添加"，否则同一行看不出模型多大。
  await page.getByRole('button', { name: '测试连接 / 获取模型', exact: true }).click();
  await page.getByRole('dialog', { name: '添加服务端模型' }).waitFor();
  const usedRow = page.locator('.model-picker-row.used', { hasText: 'GPT-4o' });
  const usedFacts = await usedRow.innerText();
  for (const fact of ['已添加', '上下文 128,000', '输出上限 16,384', '输入 text / image', '思考 low / medium / high（默认 high）']) assert.ok(usedFacts.includes(fact), `已添加的行仍应显示「${fact}」，实际：${usedFacts}`);
  // 淡化但不能淡到读不出来：按计算样式算出的对比度不得低于 2（0.55 时只有 1.74）。
  const usedContrast = await usedRow.evaluate(el => { const o = parseFloat(getComputedStyle(el).opacity); const [r, g, b] = getComputedStyle(el.querySelector('.model-picker-facts')).color.match(/[\d.]+/g).slice(0, 3).map(Number); const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); }; const bg = [246, 247, 245]; const eff = [r, g, b].map((v, i) => v * o + bg[i] * (1 - o)); const [hi, lo] = [lum(eff), lum(bg)].sort((a, b) => b - a); return +((hi + 0.05) / (lo + 0.05)).toFixed(2); });
  assert.ok(usedContrast >= 2, `已添加行的模型信息对比度不应低于 2，实际 ${usedContrast}`);
  await page.getByRole('button', { name: '关闭添加模型' }).click();
  await page.getByRole('dialog', { name: '添加服务端模型' }).waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.settings-card').last().getByLabel('图片输入', { exact: true }).isChecked(), false, 'unknown models should keep image input unchecked');
  // 写盘失败时不能悄悄丢掉改动：留在原来的设置项，草稿还在，提示说清原因。
  const firstModelId = page.locator('.settings-card').filter({ has: page.getByLabel('模型 ID', { exact: true }) }).first().getByLabel('模型 ID', { exact: true });
  const originalModelId = await firstModelId.inputValue();
  const toastBeforeFailure = await page.evaluate(() => document.querySelector('.toast')?.textContent || '');
  await firstModelId.fill('');
  assert.equal(await page.locator('.settings-status').innerText(), '未保存', '有改动时顶栏应说明还没写盘');
  await page.locator('.settings-nav').getByRole('button', { name: '外观' }).click();
  await waitFor(page, before => { const text = document.querySelector('.toast')?.textContent || ''; return !!text && text !== before; }, toastBeforeFailure);
  assert.match(await page.locator('.toast').innerText(), /模型 ID/, '写盘失败应说明原因');
  assert.ok(await page.locator('.settings-content.connections').count(), '写盘失败时应留在原来的设置项');
  assert.equal(await firstModelId.inputValue(), '', '失败后草稿应留在页面上');
  await firstModelId.fill(originalModelId);
  await page.locator('.preset-row').getByRole('button', { name: 'Gemini', exact: true }).click();
  assert.equal(await page.getByLabel(/^接口协议/).inputValue(), 'gemini');
  assert.equal(await page.getByLabel(/^Base URL/).inputValue(), 'https://generativelanguage.googleapis.com/v1beta');
  await page.getByLabel(/^Base URL/).fill(baseUrl.replace('/v1', '/v1beta'));
  await page.getByRole('button', { name: '测试连接 / 获取模型', exact: true }).click();
  await addServerModel('fixture-model', { fetched: true });
  assert.equal(await page.getByLabel('模型 ID', { exact: true }).inputValue(), 'fixture-model');
  assert.equal(await page.getByLabel(/^思考参数/).inputValue(), 'effort');
  assert.equal(await page.getByLabel('上下文窗口（token）', { exact: true }).inputValue(), '1000000');
  assert.equal(await page.getByLabel('最大输出（token）', { exact: true }).inputValue(), '65536');
  await openSettingsTab(page, '系统提示词库', 'prompts');
  await page.getByRole('button', { name: '添加角色', exact: true }).click();
  // 新角色排在已有角色卡片之前，所以它的字段是第一个而不是最后一个。
  assert.equal(await page.locator('.settings-card h3').first().innerText(), '新角色', '新角色应排在已有角色卡片前面');
  await page.getByLabel('角色名称', { exact: true }).first().fill('测试研究助手');
  assert.equal(await page.getByLabel('角色名称', { exact: true }).first().evaluate(el => getComputedStyle(el.parentElement).display), 'grid', '角色名称与单行文本框并排');
  await page.getByLabel('角色系统提示词', { exact: true }).first().fill('你是测试研究助手，优先使用证据回答。');
  const roleId = await page.getByLabel(/^新对话默认角色/).locator('option', { hasText: '测试研究助手' }).getAttribute('value');
  assert.ok(roleId, '新角色应出现在"新对话默认角色"下拉里');
  await page.getByLabel(/^新对话默认角色/).selectOption(roleId);
  // 改动不再要手动保存：切换设置项时自动写盘，切回来内容还在。
  await openSettingsTab(page, '联网搜索', 'search');
  // 自动保存要明说一声，别让人以为改动没落地。
  assert.match(await page.locator('.toast').innerText(), /已经自动保存/, '自动保存后应提示"已经自动保存"');
  await openSettingsTab(page, '系统提示词库', 'prompts');
  assert.equal(await page.getByLabel('角色名称', { exact: true }).first().inputValue(), '测试研究助手', '切换设置项后改动应保留');
  assert.equal(await page.getByLabel('角色系统提示词', { exact: true }).first().inputValue(), '你是测试研究助手，优先使用证据回答。', '切换设置项后提示词应保留');
  await page.getByTitle('返回聊天', { exact: true }).click();
  await page.locator('.settings-page').waitFor({ state: 'hidden' });
  const presets = await page.evaluate(() => window.seekie.load());
  // 两个 DeepSeek 预设各留下一个 deepseek-flash：兼容协议的不带原生搜索，Anthropic 的带。
  const flashModels = presets.settings.models.filter(m => m.model === 'deepseek-flash');
  assert.deepEqual([...new Set(flashModels.map(m => m.nativeSearch))].sort(), [false, true], 'OpenAI 兼容预设不带原生搜索，Anthropic 预设带');
  // Verify that the connection's defaults survive save/reopen and renaming.
  const chatHeaderHeight = await page.locator('.chat-header').evaluate(el => el.getBoundingClientRect().height);
  await page.getByRole('button', { name: /^设置/ }).click();
  await openSettingsTab(page, '联网搜索', 'search');
  // 设置页顶栏与对话页顶栏同高：两页来回切换时内容不会往下跳一截。
  const settingsHeaderHeight = await page.locator('.settings-header').evaluate(el => el.getBoundingClientRect().height);
  assert.equal(settingsHeaderHeight, chatHeaderHeight, '设置页顶栏应与对话页顶栏同高');
  assert.equal(await page.getByRole('button', { name: '保存设置', exact: true }).count(), 0, '不再需要手动保存');
  assert.equal(await page.locator('.settings-status').innerText(), '自动保存', '顶栏应说明改动会自动写盘');
  assert.equal(await page.getByRole('heading', { name: 'Firecrawl', exact: true }).count(), 1);
  assert.equal(await page.getByRole('heading', { name: 'AnySearch', exact: true }).count(), 1);
  assert.equal(await page.getByLabel('API Key（可选）').count(), 4, 'Tavily / Firecrawl / AnySearch / DeepSeek 四家的密钥都可留空');
  // Search preferences are global defaults; they only change the fallback order of the auto mode.
  assert.deepEqual(await page.getByLabel('新对话的搜索模式').locator('option').allTextContents(), ['自动联网（默认）', '模型原生', 'Exa', 'Ollama Cloud', 'Tavily', 'Firecrawl', 'AnySearch', 'DeepSeek 搜索', '关闭']);
  assert.equal(await page.getByLabel('新对话的搜索模式').inputValue(), 'auto');
  assert.equal(await page.getByRole('checkbox', { name: '自动模式下优先使用模型原生搜索' }).isChecked(), true, '默认原生搜索优先');
  // The external head and the default webpage reader are separate preferences; both land in settings.
  // The dropdown lists the built-in priority order: Tavily first, DeepSeek (billed per call) last.
  const preferredExternal = page.getByLabel('自动模式下优先使用的外部搜索');
  assert.deepEqual(await preferredExternal.locator('option').allTextContents(), ['默认顺序（内置）', 'Tavily', 'Exa（需 API Key）', 'Ollama Cloud（需 API Key）', 'AnySearch', 'Firecrawl', 'DeepSeek 搜索（按次计费）']);
  assert.equal(await preferredExternal.inputValue(), 'auto');
  await page.getByRole('checkbox', { name: '自动模式下优先使用模型原生搜索' }).uncheck();
  await preferredExternal.selectOption('tavily');
  await page.getByLabel('新对话的默认读取网页方法').selectOption('last');
  // 离开设置页时自动写盘，不需要再按一次保存。
  await page.getByTitle('返回聊天', { exact: true }).click();
  await page.locator('.settings-page').waitFor({ state: 'hidden' });
  assert.deepEqual(await page.evaluate(async () => { const s = await window.seekie.load(); return [s.settings.defaultSearch, s.settings.preferNativeSearch, s.settings.preferredExternalSearch, s.settings.defaultWebFetch]; }), ['auto', false, 'tavily', 'last']);
  // "上次使用" has nothing recorded yet, so a new chat still starts on the automatic reader.
  const readerBefore = await page.evaluate(async () => { const s = await window.seekie.load(); return { count: s.conversations.length, selected: s.selectedId }; });
  await page.getByRole('button', { name: /新建对话/ }).first().click();
  await waitFor(page, async expected => (await window.seekie.load()).conversations.length === expected, readerBefore.count + 1);
  const probeChat = await page.evaluate(async () => (await window.seekie.load()).selectedId);
  const inheritedFetch = await page.evaluate(async () => { const s = await window.seekie.load(), c = s.conversations.find(item => item.id === s.selectedId); return c.branches.find(b => b.id === c.activeBranchId).config.webFetch; });
  assert.equal(inheritedFetch, 'auto', '“上次使用”在没有记录时应回落到自动读取网页');
  // Drop the probe chat again and put the preferences back, so later stages see the state they expect.
  await page.evaluate(async before => {
    const s = await window.seekie.load();
    s.conversations = s.conversations.filter(c => c.id !== before.probe);
    s.selectedId = before.selected;
    s.settings.defaultSearch = 'auto'; s.settings.preferNativeSearch = true; s.settings.preferredExternalSearch = 'auto'; s.settings.defaultWebFetch = 'auto';
    await window.seekie.save(s); window.dispatchEvent(new Event('seekie-reload'));
  }, { probe: probeChat, ...readerBefore });
  await waitFor(page, async expected => (await window.seekie.load()).conversations.length === expected, readerBefore.count);
  // Saving closes the settings page, so open it again for the steps that follow.
  await page.getByRole('button', { name: /^设置/ }).click();
  await openSettingsTab(page, '模型服务', 'connections');
  await openSettingsTab(page, '模型服务', 'connections');
  await page.locator('.connection-tabs').getByRole('button', { name: '重命名的兼容服务', exact: true }).click();
  await page.getByRole('button', { name: '手动添加', exact: true }).click();
  assert.deepEqual(await page.getByLabel(/^思考参数/).evaluateAll(els => els.map(el => el.value)), ['effort', 'effort']);
  await page.getByTitle('返回聊天', { exact: true }).click();
  await page.evaluate(async baseUrl => {
    const state = await window.seekie.load();
    const connections = ['chat','responses','anthropic','gemini'].map(protocol => ({ id: crypto.randomUUID(), name: '本地模拟 ' + protocol, protocol, baseUrl: protocol === 'gemini' ? baseUrl.replace('/v1', '/v1beta') : baseUrl, apiKey: 'fixture-secret', headers: { 'x-fixture-secret': 'header-secret' }, timeout: 30, proxy: '' }));
    state.settings.connections = connections;
    state.settings.firecrawlKey = 'firecrawl-fixture-secret';
    state.settings.anysearchKey = 'anysearch-fixture-secret';
    state.settings.deepseekKey = 'deepseek-fixture-secret';
    state.settings.models = connections.map(c => ({ id: crypto.randomUUID(), connectionId: c.id, name: '模拟 ' + c.protocol, model: 'fixture', contextWindow: 128000, maxOutput: 65_536, vision: true, tools: true, nativeSearch: c.protocol !== 'chat', reasoning: ['chat', 'gemini'].includes(c.protocol) ? 'effort' : 'none', efforts: ['low','medium','high'], temperature: false }));
    state.settings.defaultModel = state.settings.models[0].id;
    state.settings.titleModel = state.settings.models[0].id;
    await window.seekie.save(state); window.dispatchEvent(new Event('seekie-reload'));
  }, baseUrl);
  await page.getByRole('button', { name: /新建对话/ }).first().click();
  const input = page.getByRole('textbox', { name: '消息输入' });
  await page.getByRole('combobox', { name: '思考等级' }).selectOption('high');
  const toolbar = page.locator('.composer-bottom');
  assert.equal(await toolbar.getByRole('button', { name: '聊天模型' }).count(), 1);
  const modelSelector = toolbar.getByRole('button', { name: '聊天模型' });
  assert.equal(await modelSelector.getAttribute('title'), '模拟 chat | 本地模拟 chat');
  // The drawn list keeps the native select's alphabetical order, and the full list stays complete.
  await modelSelector.click();
  await page.locator('.model-select-popover').waitFor();
  assert.equal(await page.locator('.model-select-popover').getByRole('option').count(), 4, '每个模型都应出现在完整列表里');
  assert.deepEqual(await page.locator('.model-select-popover [role="option"]').allTextContents(), ['模拟 anthropic | 本地模拟 anthropic', '模拟 chat | 本地模拟 chat', '模拟 gemini | 本地模拟 gemini', '模拟 responses | 本地模拟 responses']);
  assert.deepEqual(await page.locator('.model-select-heading').allTextContents(), ['全部模型'], '还没有收藏时只显示完整列表');
  // Starring a model adds a 收藏 section above the list and takes the model out of 最近使用.
  await page.locator('.model-select-popover').getByRole('button', { name: '收藏 模拟 chat' }).first().click();
  assert.deepEqual(await page.locator('.model-select-heading').allTextContents(), ['收藏', '全部模型']);
  // A favourited model is starred in both places it is listed: the shortcut section above and the
  // complete list below, which stays complete on purpose.
  assert.equal(await page.locator('.model-select-star.on').count(), 2);
  assert.deepEqual(await page.locator('.model-select-section').first().locator('[role="option"]').allTextContents(), ['模拟 chat | 本地模拟 chat']);
  assert.equal(await page.locator('.model-select-popover [role="option"]').count(), 5, '收藏区 1 条加上完整列表 4 条');
  // The star button owns the right edge of its row, so the column has to line up across rows, but
  // the glyph itself must sit centred inside that button and carry no button background: it was
  // previously flush right (flex-end plus left padding) and floated on a grey box.
  const pickerStyle = await page.locator('.model-select-popover').evaluate(el => {
    const panel = el.getBoundingClientRect(), cs = getComputedStyle(el);
    const stars = [...el.querySelectorAll('.model-select-star')];
    const contentRight = panel.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth);
    return {
      columnGaps: [...new Set(stars.map(s => Math.round((contentRight - s.getBoundingClientRect().right) * 10) / 10))],
      centred: stars.every(s => { const b = s.getBoundingClientRect(), i = s.querySelector('svg').getBoundingClientRect(); return Math.abs((i.left - b.left) - (b.right - i.right)) <= 0.5; }),
      backgrounds: [...new Set(stars.map(s => getComputedStyle(s).backgroundColor))],
      justify: getComputedStyle(stars[0]).justifyContent, starWidth: getComputedStyle(stars[0]).width
    };
  });
  assert.deepEqual(pickerStyle.columnGaps, [0], '星标按钮应贴住行内容右边缘，且所有行对齐成同一列');
  assert.equal(pickerStyle.centred, true, '星形应在按钮内水平居中');
  assert.deepEqual(pickerStyle.backgrounds, ['rgba(0, 0, 0, 0)'], '星标不应有按钮底色');
  assert.equal(pickerStyle.justify, 'center', '.popover button 的 justify-content 会压过裸类名，星标规则必须挂在面板作用域下');
  assert.equal(pickerStyle.starWidth, '26px', '星标点击区宽度不应被 padding 挤掉');
  await page.locator('.model-select-popover').getByRole('button', { name: '取消收藏 模拟 chat' }).first().click();
  assert.deepEqual(await page.locator('.model-select-heading').allTextContents(), ['全部模型']);
  assert.equal(await page.evaluate(async () => (await window.seekie.load()).settings.favoriteModels.length), 0, '取消收藏应写回设置');
  await page.keyboard.press('Escape');
  await page.locator('.model-select-popover').waitFor({ state: 'hidden' });
  // Style regressions. Everything above only reads text and roles, so a class name that drifts away
  // from its rule, or a rule that loses a specificity fight, passes the whole suite while the panel
  // renders with the global button styles. Both happened here once already; these assertions are
  // what makes the next one loud.
  // Playwright leaves the pointer sitting on the button after clicking it, so sampling straight away
  // measures the hover background rather than the idle one. Move the pointer away first.
  // The global button rule transitions the background over 150ms, so both the idle and the open
  // colour have to settle before they are compared — sampling mid-transition reads a partial alpha.
  await page.mouse.move(2, 2);
  await page.waitForTimeout(250);
  const triggerStyle = await modelSelector.evaluate(el => {
    const label = el.querySelector('span'), cs = getComputedStyle(el);
    return { border: cs.borderTopWidth, radius: cs.borderTopLeftRadius, background: cs.backgroundColor, color: cs.color, whiteSpace: getComputedStyle(label).whiteSpace, clipped: el.classList.contains('clipped') };
  });
  assert.equal(triggerStyle.border, '0px', '模型选择按钮不应有边框');
  assert.equal(triggerStyle.radius, '8px', '模型选择按钮应与"会话选项"一样有圆角');
  assert.equal(triggerStyle.background, 'rgba(0, 0, 0, 0)', '未激活时模型选择按钮应无底色');
  assert.equal(triggerStyle.whiteSpace, 'nowrap', '模型名称应单行显示');
  assert.equal(triggerStyle.clipped, false, '名称未超出时不该加淡出遮罩');
  // While the list is up the button itself turns into the open-state cue, so it must not look idle.
  // The colour is compared against --accent-bg rather than a literal, so this also holds in dark mode.
  await modelSelector.click();
  await page.locator('.model-select-popover').waitFor();
  await page.waitForTimeout(250);
  const openStyle = await modelSelector.evaluate(el => {
    const probe = document.createElement('div');
    probe.style.background = getComputedStyle(document.documentElement).getPropertyValue('--accent-bg').trim();
    document.body.appendChild(probe);
    const accentBg = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return { background: getComputedStyle(el).backgroundColor, color: getComputedStyle(el).color, accentBg, expanded: el.getAttribute('aria-expanded') };
  });
  assert.equal(openStyle.expanded, 'true', '浮层打开时按钮应标记为展开');
  assert.equal(openStyle.background, openStyle.accentBg, '浮层打开时按钮底色应为 --accent-bg');
  assert.equal(openStyle.color, triggerStyle.color, '按下时不应改变模型名称的字色');
  await page.keyboard.press('Escape');
  await page.locator('.model-select-popover').waitFor({ state: 'hidden' });
  await page.mouse.move(2, 2);
  await page.waitForTimeout(250);
  assert.equal(await modelSelector.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)', '关闭后按钮应恢复无底色');
  // Force the overflow branch: the fixture names are short, so shrink the label box until it clips.
  await toolbar.evaluate(el => { el.style.maxWidth = '96px'; });
  await page.locator('.model-select-trigger.clipped').waitFor();
  const clippedStyle = await modelSelector.evaluate(el => {
    const label = el.querySelector('span'), ls = getComputedStyle(label);
    return { mask: ls.maskImage || ls.webkitMaskImage, overflow: ls.textOverflow, scrollable: label.scrollWidth > label.clientWidth };
  });
  assert.ok(clippedStyle.scrollable, '收窄后名称文本确实应超出可视宽度');
  assert.match(clippedStyle.mask, /linear-gradient/, '超长名称应淡出截断，而不是省略号');
  assert.equal(clippedStyle.overflow, 'clip', '淡出截断时不应再显示省略号');
  assert.equal(await modelSelector.evaluate(el => el.querySelector('span').getClientRects().length), 1, '名称应始终只有一行');
  await toolbar.evaluate(el => { el.style.maxWidth = ''; });
  // 模型选择与思考等级并排放着：都没有边框，两半等高，悬停时背景色相同。
  const modelGroup = toolbar.locator('.composer-models');
  const modelButton = modelGroup.getByRole('button', { name: '聊天模型' });
  const effortSelect = modelGroup.getByRole('combobox', { name: '思考等级' });
  assert.equal(await modelGroup.evaluate(el => getComputedStyle(el).borderTopWidth), '0px', '模型与思考等级这一组不应有外框');
  assert.equal(await modelGroup.locator('.reasoning-selector').evaluate(el => getComputedStyle(el).borderLeftWidth), '0px', '两半之间不应有分隔线');
  const halfHeights = await modelGroup.evaluate(el => {
    const button = el.querySelector('.model-select-trigger'), select = el.querySelector('.reasoning-selector select');
    return { button: button.getBoundingClientRect().height, select: select.getBoundingClientRect().height };
  });
  assert.ok(Math.abs(halfHeights.button - halfHeights.select) < 0.5, `两半应等高：${halfHeights.button} vs ${halfHeights.select}`);
  // 点击思考等级不应再出现蓝色焦点框：焦点提示交给 .composer:focus-within 的整框描边。
  // 先制造一次键盘交互，让 Chromium 认定"最近是键盘操作"，:focus-visible 才会真的命中，
  // 否则全局那条 select:focus-visible 的蓝框规则根本不会生效，断言就成了空过。
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })));
  await effortSelect.evaluate(el => el.focus());
  await page.waitForTimeout(120);
  const focusRing = await effortSelect.evaluate(el => {
    const cs = getComputedStyle(el);
    return { focusVisible: el.matches(':focus-visible'), style: cs.outlineStyle, color: cs.outlineColor, composerBorder: getComputedStyle(el.closest('.composer')).borderTopColor };
  });
  assert.equal(focusRing.focusVisible, true, '应真的命中 :focus-visible，否则下面的断言是空过');
  assert.equal(focusRing.style, 'none', `思考等级获得焦点时不应有焦点框：${focusRing.color}`);
  assert.equal(focusRing.composerBorder, await page.evaluate(() => `rgb(${parseInt(getComputedStyle(document.documentElement).getPropertyValue('--accent').trim().slice(1,3),16)}, ${parseInt(getComputedStyle(document.documentElement).getPropertyValue('--accent').trim().slice(3,5),16)}, ${parseInt(getComputedStyle(document.documentElement).getPropertyValue('--accent').trim().slice(5,7),16)})`), '焦点落在思考等级上时，输入框整框应变成强调色，键盘用户仍有提示');
  await effortSelect.evaluate(el => el.blur());
  await page.mouse.move(5, 5);
  assert.equal(await modelButton.evaluate(el => el.querySelectorAll('svg').length), 0, '模型按钮末尾不再有下拉箭头');
  const connectionName = modelButton.locator('.model-connection');
  assert.equal(await connectionName.count(), 1, '连接名应单独一段');
  assert.equal(await connectionName.evaluate(el => getComputedStyle(el).color), await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--muted').trim().replace('#', '#') && `rgb(${parseInt(getComputedStyle(document.documentElement).getPropertyValue('--muted').trim().slice(1,3),16)}, ${parseInt(getComputedStyle(document.documentElement).getPropertyValue('--muted').trim().slice(3,5),16)}, ${parseInt(getComputedStyle(document.documentElement).getPropertyValue('--muted').trim().slice(5,7),16)})`), '连接名应为 --muted');
  await modelButton.hover(); await page.waitForTimeout(250);
  const modelHover = await modelButton.evaluate(el => getComputedStyle(el).backgroundColor);
  await effortSelect.hover(); await page.waitForTimeout(250);
  const effortHover = await effortSelect.evaluate(el => getComputedStyle(el).backgroundColor);
  assert.notEqual(modelHover, 'rgba(0, 0, 0, 0)', '悬停应真的出现背景色，否则下面的相等是空过');
  assert.equal(effortHover, modelHover, `思考等级悬停背景应与模型按钮一致：${effortHover} vs ${modelHover}`);
  await page.mouse.move(5, 5);
  await page.locator('.model-select-trigger.clipped').waitFor({ state: 'detached' }).catch(() => {});
  await page.locator('.header-title small.model-label').innerText();
  assert.equal(await page.locator('.header-title small.model-label').getAttribute('title'), '模拟 chat | 本地模拟 chat');
  // 顶栏在模型名后带上当前分支用的角色预设名。
  const roleLabel = page.locator('.header-title small.role-preset');
  assert.equal(await roleLabel.count(), 1, '顶栏应显示角色预设名');
  assert.equal((await roleLabel.innerText()).replace(/^·/, ''), await page.evaluate(async () => { const s = await window.seekie.load(), c = s.conversations.find(x => x.id === s.selectedId), b = c.branches.find(x => x.id === c.activeBranchId); return s.settings.promptPresets.find(p => p.content === b.config.system)?.name || ''; }), '显示的应是与分支提示词匹配的那个预设名');
  assert.equal((await roleLabel.innerText()).trim(), (await roleLabel.innerText()).trim().replace(/^·\s*/, ''), '角色预设名前不应有间隔点');
  // 分支用的模型被删掉之后，模型按钮不该空着：自动换成一个还在的模型，用户才能接着聊。
  const snapshot = await page.evaluate(async () => JSON.stringify(await window.seekie.load()));
  const victim = await page.evaluate(async () => {
    const state = await window.seekie.load();
    const conversation = state.conversations.find(c => c.id === state.selectedId);
    const branch = conversation.branches.find(b => b.id === conversation.activeBranchId);
    const gone = state.settings.models.find(m => m.id === branch.config.modelId);
    state.settings.models = state.settings.models.filter(m => m.id !== gone.id);
    state.settings.defaultModel = ''; state.settings.recentModels = [];
    await window.seekie.save(state); window.dispatchEvent(new Event('seekie-reload'));
    return { id: gone.id, name: gone.name };
  });
  // 渲染进程重新载入设置后会自愈：分支改指到一个还在的模型。
  await waitFor(page, async id => {
    const state = await window.seekie.load();
    const conversation = state.conversations.find(c => c.id === state.selectedId);
    const branch = conversation.branches.find(b => b.id === conversation.activeBranchId);
    return !!branch.config.modelId && branch.config.modelId !== id && state.settings.models.some(m => m.id === branch.config.modelId);
  }, victim.id);
  const healedTitle = await modelSelector.getAttribute('title');
  assert.ok(healedTitle && healedTitle !== '选择模型', `模型被删后按钮应显示某个模型，实际：${healedTitle}`);
  assert.ok(!healedTitle.includes(victim.name), `按钮不该再显示被删掉的模型，实际：${healedTitle}`);
  // 换了模型要说一声：老对话忽然换了模型，用户得知道为什么。
  const notice = page.locator('.toast');
  await notice.waitFor({ timeout: 5000 });
  const noticeText = (await notice.innerText()).trim();
  assert.match(noticeText, /原有模型暂不可用，已自动切换到/, `应提示原有模型不可用并已自动切换，实际：${noticeText}`);
  assert.ok(!noticeText.includes(victim.name), `提示里不该再提被删掉的模型，实际：${noticeText}`);
  await page.screenshot({ path: join(directory, 'model-switched-notice.png') });
  // 复原整份状态，后面的阶段还要用这些模型。
  await page.evaluate(async text => { await window.seekie.save(JSON.parse(text)); window.dispatchEvent(new Event('seekie-reload')); }, snapshot);
  await waitFor(page, async id => {
    const state = await window.seekie.load();
    const conversation = state.conversations.find(c => c.id === state.selectedId);
    const branch = conversation.branches.find(b => b.id === conversation.activeBranchId);
    return branch.config.modelId === id;
  }, victim.id);
  assert.equal(await modelSelector.getAttribute('title'), '模拟 chat | 本地模拟 chat', '复原后模型按钮应回到原样');
  assert.equal(await toolbar.getByRole('combobox', { name: '思考等级' }).count(), 1);
  // 折叠状态的当前值保持弱化层级，展开后的选项列表提到正文色；只断言计算样式里的颜色，
  // 因为原生下拉弹层在无头环境里画不出来。
  const effortColors = await page.locator('.reasoning-selector select').first().evaluate(el => ({
    closed: getComputedStyle(el).color, open: getComputedStyle(el.querySelector('option')).color, background: getComputedStyle(el.querySelector('option')).backgroundColor,
    muted: getComputedStyle(document.documentElement).getPropertyValue('--muted').trim(), text: getComputedStyle(document.documentElement).getPropertyValue('--text').trim(), panel: getComputedStyle(document.documentElement).getPropertyValue('--panel').trim()
  }));
  const rgbOf = hex => `rgb(${[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
  assert.equal(effortColors.closed, rgbOf(effortColors.muted), '思考等级框当前值仍为 --muted');
  assert.equal(effortColors.open, rgbOf(effortColors.text), '下拉列表文字为 --text');
  assert.equal(effortColors.background, rgbOf(effortColors.panel), '下拉列表底色与正文成对');
  // 会话选项按钮的文字改成了角色预设名，可访问名里仍带着"会话选项"；mini-dot 去掉了。
  const optionButton = toolbar.getByRole('button', { name: /会话选项/ });
  assert.equal(await optionButton.count(), 1);
  const optionText = (await optionButton.innerText()).trim();
  assert.ok(optionText.length > 0, '按钮应显示角色预设名');
  assert.ok(!optionText.includes('会话选项'), '按钮文字应改为角色预设名');
  assert.equal(await optionButton.locator('.mini-dot').count(), 0, '不应再有 mini-dot');
  // 角色名是主角，用正文色；右边配一个弱化的下拉箭头，说明这按钮能展开。
  const optionStyle = await optionButton.evaluate(el => {
    const chevron = el.querySelector('.option-chevron');
    return { color: getComputedStyle(el).color, chevron: !!chevron, chevronColor: chevron ? getComputedStyle(chevron).color : '' };
  });
  assert.equal(optionStyle.color, rgbOf(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--text').trim())), '角色名按钮的文字应为 --text');
  assert.equal(optionStyle.chevron, true, '角色名按钮右边应有下拉箭头');
  assert.equal(optionStyle.chevronColor, rgbOf(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--muted').trim())), '下拉箭头用 --muted');
  // 模型选择与思考等级移到发送按钮左边。
  const bottomOrder = await toolbar.evaluate(el => [...el.querySelectorAll('.composer-bottom > *')].map(c => c.className.split(' ')[0] || c.tagName.toLowerCase()));
  const modelsAt = bottomOrder.indexOf('composer-models'), sendAt = bottomOrder.indexOf('send-button');
  assert.ok(modelsAt >= 0 && modelsAt < sendAt, `模型选择应排在发送按钮左边：${bottomOrder.join(' → ')}`);
  await optionButton.click();
  assert.equal(await page.getByLabel('系统提示词', { exact: true }).inputValue(), '你是测试研究助手，优先使用证据回答。');
  const searchMode = page.locator('.inline-config-field').first().locator('select');
  // 关闭 is offered last, after every concrete way of searching.
  assert.deepEqual(await searchMode.locator('option').allTextContents(), ['自动联网（默认）', '模型原生', 'Exa', 'Ollama Cloud', 'Tavily', 'Firecrawl', 'AnySearch', 'DeepSeek 搜索（按次计费）', '关闭']);
  assert.equal(await searchMode.locator('option[value="tavily"]').isDisabled(), false);
  const webReading = page.getByRole('combobox', { name: '读取网页' });
  assert.deepEqual(await webReading.locator('option').allTextContents(), ['自动（默认）', 'Exa', 'Ollama Cloud', 'Tavily', 'Firecrawl', 'AnySearch', 'DeepSeek Fetch（按次计费）', '本地读取', '关闭']);
  assert.equal(await webReading.locator('option[value="tavily"]').isDisabled(), false);
  // 本次运行配置了 DeepSeek 密钥，按次计费的两项应可选用并在文案里标明计费方式。
  assert.equal(await searchMode.locator('option[value="deepseek"]').isDisabled(), false, '配了密钥后应能显式选择 DeepSeek 搜索');
  assert.equal(await webReading.locator('option[value="deepseek"]').isDisabled(), false, '配了密钥后应能显式选择 DeepSeek Fetch');
  assert.match(await searchMode.locator('option[value="deepseek"]').innerText(), /按次计费/, '按次计费的服务必须在选项里标明');
  assert.equal(await webReading.inputValue(), 'auto');
  assert.deepEqual(await page.locator('.inline-config-field').evaluateAll(fields => fields.map(field => getComputedStyle(field).display)), ['grid', 'grid']);
  await webReading.selectOption('local');
  await waitFor(page, async () => {
    const state = await window.seekie.load(); const conversation = state.conversations.find(c => c.id === state.selectedId);
    return conversation.branches.find(b => b.id === conversation.activeBranchId).config.webFetch === 'local';
  });
  await page.locator('.message-scroll').click({ position: { x: 12, y: 12 } });
  await page.locator('.config-popover').waitFor({ state: 'hidden' });
  await toolbar.getByRole('button', { name: '会话选项' }).click();
  await page.getByRole('combobox', { name: '系统提示词预设', exact: true }).selectOption('coding');
  await page.getByLabel('系统提示词', { exact: true }).fill('当前分支定制提示词。');
  await page.getByRole('button', { name: '关闭会话选项', exact: true }).click();
  await page.locator('.config-popover').waitFor({ state: 'hidden' });
  const networkToggle = toolbar.getByRole('button', { name: '联网', exact: true });
  assert.equal(await networkToggle.getAttribute('aria-pressed'), 'true');
  assert.equal(await networkToggle.innerText(), '联网搜索', '联网开关改为纯文字标签');
  assert.equal(await networkToggle.locator('.network-icon').count(), 0, '不再有地球图标');
  // 开启状态不再用强调色，状态由文字本身说明；左边留白收一点。
  const toggleStyle = await networkToggle.evaluate(el => {
    const cs = getComputedStyle(el);
    return { color: cs.color, marginLeft: cs.marginLeft };
  });
  assert.equal(toggleStyle.color, rgbOf(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--muted').trim())), '联网开关的文字应为 --muted，不因开启而变强调色');
  assert.equal(toggleStyle.marginLeft, '-5px', '联网开关左边距应为 -5px');
  await networkToggle.click();
  await waitFor(page, async () => {
    const state = await window.seekie.load(); const conversation = state.conversations.find(c => c.id === state.selectedId);
    const config = conversation.branches.find(b => b.id === conversation.activeBranchId).config;
    return config.search === 'off' && config.webFetch === 'off';
  });
  assert.equal(await networkToggle.getAttribute('aria-pressed'), 'false');
  assert.equal(await networkToggle.innerText(), '联网搜索：关', '关闭时文字应变为"联网搜索：关"');
  await networkToggle.click();
  await waitFor(page, async () => {
    const state = await window.seekie.load(); const conversation = state.conversations.find(c => c.id === state.selectedId);
    const config = conversation.branches.find(b => b.id === conversation.activeBranchId).config;
    return config.search === 'auto' && config.webFetch === 'auto';
  });
  assert.equal(await networkToggle.getAttribute('aria-pressed'), 'true');
  assert.equal(await networkToggle.locator('.network-icon.off').count(), 0);
  const layout = await toolbar.evaluate(el => { const text = document.querySelector('textarea[aria-label="消息输入"]').getBoundingClientRect(); const send = el.querySelector('.send-button').getBoundingClientRect(); return { textBottom: text.bottom, controlTop: el.getBoundingClientRect().top, sendLeft: send.left, controls: [...el.querySelectorAll('select')].map(s => s.getBoundingClientRect().right) }; });
  assert.ok(layout.controlTop >= layout.textBottom); assert.ok(layout.controls.every(right => right < layout.sendLeft));
  assert.equal(await page.getByText('AI 的回答可能有误，请核实重要信息。', { exact: true }).count(), 0);
  const header = await page.locator('.chat-header').evaluate(el => {
    const title = el.querySelector('.header-title > span').getBoundingClientRect();
    const model = el.querySelector('.header-title small').getBoundingClientRect();
    return { height: el.getBoundingClientRect().height, titleCenter: (title.top + title.bottom) / 2, modelCenter: (model.top + model.bottom) / 2 };
  });
  assert.equal(header.height, 32); assert.ok(Math.abs(header.titleCenter - header.modelCenter) < 2);
  const grip = page.getByRole('separator', { name: '调整输入框高度' });
  const initialHeight = (await input.boundingBox()).height;
  async function dragComposerResize() {
    const gripBox = await grip.boundingBox(), centerX = gripBox.x + gripBox.width / 2, centerY = gripBox.y + gripBox.height / 2;
    await page.mouse.move(centerX, centerY); await page.mouse.down();
    await waitFor(page, () => document.querySelector('.composer-resize').hasPointerCapture(1));
    // Chromium coalesces moves that land in one frame, and a coalesced batch followed by pointerup
    // loses the intermediate positions; let each step settle so the drag reflects real pointer input.
    for (let step = 1; step <= 5; step++) { await page.mouse.move(centerX, centerY - step * 20); await page.waitForTimeout(30); }
    await page.mouse.up(); await page.waitForTimeout(250);
    return await input.evaluate(el => el.getBoundingClientRect().height);
  }
  let resizedHeight = await dragComposerResize();
  if (resizedHeight < initialHeight + 95) resizedHeight = await dragComposerResize();
  assert.ok(resizedHeight >= initialHeight + 95, `输入框拖动高度未生效：${initialHeight} -> ${resizedHeight}`);
  await grip.focus(); await page.keyboard.press('End');
  assert.ok((await input.boundingBox()).height <= Math.min(420, page.viewportSize()?.height * 0.45 || 420) + 1);
  await page.keyboard.press('Home'); await waitFor(page, () => document.querySelector('textarea[aria-label="消息输入"]').getBoundingClientRect().height === 47);
  const composerBox = await page.locator('.composer').boundingBox();
  assert.ok(await page.evaluate(bottom => window.innerHeight - bottom < 12, composerBox.y + composerBox.height));
  await input.fill('如何设计 Linux 聊天客户端？'); await page.getByTitle('发送消息', { exact: true }).click();
  // 发出去的那段话必须离开输入框：草稿平时只进本地缓存、不进 state，发送时把它设成空串
  // 不构成「变化」，输入框那层同步就可能收不到通知，于是文字一直留在框里。
  await waitFor(page, () => document.querySelector('textarea[aria-label="消息输入"]').value === '');
  assert.equal(await page.evaluate(async () => {
    const state = await window.seekie.load(), conversation = state.conversations.find(c => c.id === state.selectedId);
    return conversation.branches.find(b => b.id === conversation.activeBranchId).draft;
  }), '', '发送后落盘的草稿也该是空的');
  await page.locator('.message.assistant').getByText('实现思路', { exact: true }).waitFor();
  assert.equal(calls.find(c => c.path === '/v1/chat/completions').data.reasoning_effort, 'high');
  assert.match(await input.getAttribute('placeholder'), /Ctrl\+I/);
  // 占位文本要说明 Shift+回车是换行，不是发送。
  assert.match(await input.getAttribute('placeholder'), /Shift\+回车换行/);
  await page.keyboard.press('Control+f');
  const chatSearch = page.getByRole('searchbox', { name: '搜索当前分支' }); await chatSearch.waitFor();
  await chatSearch.fill('实现思路');
  await page.getByRole('button', { name: /AI · 正文/ }).first().waitFor();
  await page.keyboard.press('Control+i');
  await page.locator('.chat-search-popover').waitFor({ state: 'hidden' });
  assert.equal(await input.evaluate(el => document.activeElement === el), true, 'Ctrl+I 聚焦消息输入框');
  assert.equal(await page.locator('.message.assistant .answer-meta').first().getAttribute('aria-label'), '查看回答详情：模拟 chat');
  const uploadButton = page.getByRole('button', { name: '添加图片或附件', exact: true });
  assert.equal((await uploadButton.innerText()).trim(), '');
  assert.equal(await page.locator('.composer-bottom input[type=file]').count(), 1);
  // 按 data-id 定位：会话按最后消息时间排序，后台的自动标题一落地就可能重排，靠「第一个」
  // 会偶发拿到另一条会话（表现为重命名断言莫名其妙失败）。
  const renameId = await page.evaluate(async () => (await window.seekie.load()).selectedId);
  const chatMenu = page.locator(`.conversation-item[data-id="${renameId}"]`);
  await chatMenu.getByTitle('会话操作').click();
  await page.getByRole('menuitem', { name: '重命名', exact: true }).click();
  const renameDialog = page.getByRole('dialog', { name: '重命名对话' });
  await renameDialog.getByLabel('对话标题').fill('重命名交互检查');
  await renameDialog.getByRole('button', { name: '保存', exact: true }).click();
  await renameDialog.waitFor({ state: 'hidden' });
  assert.equal(await page.locator(`.conversation-item[data-id="${renameId}"] .conversation-select`).innerText(), '重命名交互检查');
  await page.locator(`.conversation-item[data-id="${renameId}"]`).getByTitle('会话操作').click();
  await page.locator('.conversation-popover').waitFor();
  await page.locator('.sidebar-label').click();
  await page.locator('.conversation-popover').waitFor({ state: 'hidden' });
  await page.getByTitle('停止生成', { exact: true }).waitFor({ state: 'hidden' });
  const streamPatches = await page.evaluate(() => window.__patches || []);
  assert.ok(streamPatches.length >= 1, `流式期间必须收到增量补丁（收到 ${streamPatches.length}）`);
  assert.ok(streamPatches.every((patch, index) => patch.length > 0 && (index === 0 || patch.revision > streamPatches[index - 1].revision)), '补丁必须携带正文且修订号单调递增');
  await waitFor(page, async () => (await window.seekie.load()).conversations[0].titleState === 'done');
  await assertUsageDetails(page);
  // 模型先请求工具再给正文：工具调用是模型的第一个输出，计时要算它。
  await input.fill('先问时间'); await page.getByTitle('发送消息', { exact: true }).click();
  await page.getByTitle('停止生成', { exact: true }).waitFor({ state: 'hidden' });
  const toolFirst = await page.evaluate(async () => {
    const s = await window.seekie.load(), c = s.conversations.find(x => x.id === s.selectedId);
    const answer = c.messages.filter(m => m.role === 'assistant').at(-1);
    return { hasTool: !!answer.tools.length, firstOutputMs: answer.usage?.firstOutputMs, firstTokenMs: answer.usage?.firstTokenMs, generationMs: answer.usage?.generationMs, output: answer.usage?.output };
  });
  assert.equal(toolFirst.hasTool, true, '模型应先请求了 datetime 工具');
  assert.ok(toolFirst.firstOutputMs < toolFirst.firstTokenMs, `工具调用先于正文时，首个输出应早于首字，实际 ${toolFirst.firstOutputMs} vs ${toolFirst.firstTokenMs}`);
  assert.ok(toolFirst.generationMs - toolFirst.firstOutputMs > 0, '扣掉首个输出后仍应剩下生成时间');
  await page.evaluate(async () => {
    const original = await window.seekie.load(); const id = original.selectedId;
    const promise = window.seekie.title(id);
    await new Promise(r => setTimeout(r, 50));
    const next = await window.seekie.load(); const c = next.conversations.find(c => c.id === id); c.title = '用户手动标题'; c.manualTitle = true; await window.seekie.save(next);
    await promise; window.dispatchEvent(new Event('seekie-reload'));
    if ((await window.seekie.load()).conversations.find(c => c.id === id).title !== '用户手动标题') throw new Error('后台标题覆盖了手动标题');
  });
  await page.getByRole('button', { name: /^设置/ }).click();
  await openSettingsTab(page, '系统提示词库', 'prompts');
  // 按角色名定位卡片，不依赖它在列表里的位置——新角色现在排在最前。
  await page.locator('.settings-card').filter({ has: page.locator('h3', { hasText: '测试研究助手' }) }).getByLabel('角色系统提示词', { exact: true }).fill('角色库更新后的提示词。');
  await page.getByRole('button', { name: '添加角色', exact: true }).click();
  await page.getByLabel('角色名称', { exact: true }).first().fill('临时角色');
  await page.locator('.settings-card').filter({ has: page.locator('h3', { hasText: '临时角色' }) }).getByLabel('角色系统提示词', { exact: true }).fill('仅用于测试删除。');
  // 删除角色与重置预设角色都要先确认。
  acceptDialogs = false;
  await page.getByTitle('删除角色：临时角色', { exact: true }).click();
  assert.equal(await page.locator('.settings-card').filter({ has: page.locator('h3', { hasText: '临时角色' }) }).count(), 1, '取消确认时不应删除角色');
  acceptDialogs = true;
  await page.getByTitle('删除角色：临时角色', { exact: true }).click();
  assert.equal(await page.locator('.settings-card').filter({ has: page.locator('h3', { hasText: '临时角色' }) }).count(), 0, '确认后角色应被删除');
  // “重置预设角色”把程序自带的角色恢复成默认，并补回被删掉的；用户自己的角色不动。
  await page.locator('.settings-card').filter({ has: page.locator('h3', { hasText: '通用助手' }) }).getByLabel('角色系统提示词', { exact: true }).fill('被我改过的内置提示词。');
  await page.getByTitle('删除角色：通用助手', { exact: true }).click();
  assert.equal(await page.locator('.settings-card').filter({ has: page.locator('h3', { hasText: '通用助手' }) }).count(), 0, '通用助手应已被删除');
  acceptDialogs = false;
  await page.getByRole('button', { name: '重置预设角色', exact: true }).click();
  assert.equal(await page.locator('.settings-card').filter({ has: page.locator('h3', { hasText: '通用助手' }) }).count(), 0, '取消确认时不应重置预设角色');
  acceptDialogs = true;
  await page.getByRole('button', { name: '重置预设角色', exact: true }).click();
  assert.equal(await page.locator('.settings-card').filter({ has: page.locator('h3', { hasText: '通用助手' }) }).count(), 1, '重置后通用助手应被补回');
  // 新增的内置角色不随升级自动补进旧库，重置时才补上。
  assert.equal(await page.locator('.settings-card').filter({ has: page.locator('h3', { hasText: '鲸鱼娘' }) }).count(), 1, '重置后应补上新增的内置角色');
  assert.equal(await page.locator('.settings-card').filter({ has: page.locator('h3', { hasText: '测试研究助手' }) }).count(), 1, '用户添加的角色不应受影响');
  assert.equal(await page.locator('.settings-card').filter({ has: page.locator('h3', { hasText: '测试研究助手' }) }).getByLabel('角色系统提示词', { exact: true }).inputValue(), '角色库更新后的提示词。', '用户角色连改过的提示词都不应被重置');
    assert.equal(await page.locator('.settings-card').filter({ has: page.locator('h3', { hasText: '通用助手' }) }).getByLabel('角色系统提示词', { exact: true }).inputValue(), '你是一位严谨、友善的助手。使用用户的语言回答。', '内置角色应恢复默认提示词');
  // 角色库里已经有"通用助手"时，下拉里不能再出现第二个同名的内置兜底项。
  const roleOptions = await page.getByLabel(/^新对话默认角色/).locator('option').allTextContents();
  assert.equal(roleOptions.filter(text => text.includes('通用助手')).length, 1, `下拉里应只有一个"通用助手"，实际：${roleOptions.join(' / ')}`);
  await page.screenshot({ path: join(directory, 'prompt-library.png') });
  await page.getByTitle('返回聊天', { exact: true }).click();
  await page.locator('.settings-page').waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(async () => { const s = await window.seekie.load(); return s.conversations.find(c => c.id === s.selectedId).branches[0].config.system; }), '当前分支定制提示词。');

  await page.getByTitle('从此回答创建分支', { exact: true }).first().click();
  await page.locator('.branch-pill').click();
  // 按分支 id 定位刚建出来的那一支：分支列表按更新时间排，取最后一行可能落到别的分支上
  //（重命名后 awaits 一下也能通过，于是错得很安静）。
  const forkedBranchId = await page.evaluate(async () => { const s = await window.seekie.load(); const c = s.conversations.find(c => c.id === s.selectedId); return c.activeBranchId; });
  await page.locator(`.branch-option[data-id="${forkedBranchId}"]`).getByTitle('重命名分支').click();
  const branchRenameDialog = page.getByRole('dialog', { name: '重命名分支' });
  await branchRenameDialog.waitFor({ state: 'visible' });
  await branchRenameDialog.getByLabel('分支名称').fill('Electron 方案');
  await branchRenameDialog.getByRole('button', { name: '保存', exact: true }).click();
  await waitFor(page, async name => { const s = await window.seekie.load(); return s.conversations.find(c => c.id === s.selectedId).branches.some(b => b.name === name); }, 'Electron 方案');
  await page.locator('.branch-popover').waitFor({ state: 'hidden' });
  await input.fill('只讨论 Electron 的实现'); await page.getByTitle('发送消息', { exact: true }).click();
  await page.getByTitle('停止生成', { exact: true }).waitFor({ state: 'hidden' });
  let saved = await page.evaluate(() => window.seekie.load());
  assert.equal(saved.conversations[0].branches.length, 2);
  assert.equal(saved.settings.connections[0].apiKey, '••••••••');
  assert.equal(saved.settings.connections[0].headers['x-fixture-secret'], '••••••••');
  const c = saved.conversations[0], firstAnswer = c.messages.find(m => m.role === 'assistant');
  await page.evaluate(async ({ cid, bid }) => { const s = await window.seekie.load(); s.conversations.find(c => c.id === cid).activeBranchId = bid; await window.seekie.save(s); window.dispatchEvent(new Event('seekie-reload')); }, { cid: c.id, bid: c.branches[0].id });
  await page.getByTitle('从此回答创建分支', { exact: true }).first().click();
  await input.fill('只讨论另一个方向'); await page.getByTitle('发送消息', { exact: true }).click();
  await page.getByTitle('停止生成', { exact: true }).waitFor({ state: 'hidden' });
  const lastChat = calls.filter(c => c.path === '/v1/chat/completions' && !JSON.stringify(c.data).includes('生成简短标题')).at(-1);
  assert.ok(!JSON.stringify(lastChat.data).includes('只讨论 Electron 的实现'));
  assert.ok(JSON.stringify(lastChat.data).includes('只讨论另一个方向'));
  await page.getByTitle('重新生成并保留旧回答', { exact: true }).last().click();
  await page.getByTitle('停止生成', { exact: true }).waitFor({ state: 'hidden' });
  saved = await page.evaluate(() => window.seekie.load());
  assert.equal(saved.conversations[0].branches.length, 4);
  assert.equal(saved.conversations[0].messages.filter(m => m.parentId === firstAnswer.parentId && m.role === 'assistant').length, 1);
  // Edit an assistant without another model request, then keep chatting on its new path.
  const count = calls.length;
  await page.locator('.message.assistant').last().getByTitle('编辑为新版本').click();
  await page.locator('.edit-box textarea').last().fill('手动修改的回答，保留原版本。');
  await page.getByRole('button', { name: '保存新版本' }).click();
  assert.equal(calls.length, count);
  for (let i = 0; i < 2; i++) { await input.fill(`补充问题 ${i}`); await page.getByTitle('发送消息', { exact: true }).click(); await page.getByTitle('停止生成', { exact: true }).waitFor({ state: 'hidden' }); }
  const compressionFixture = await lengthenActiveHistory(page); assert.ok(compressionFixture.userTurns >= 4); assert.equal(compressionFixture.persistedTurns, compressionFixture.userTurns);
  await page.getByRole('button', { name: '会话选项' }).click();
  // A toast may still be on screen from an earlier step, so only a *new* one counts as the error.
  const toastBeforeCompression = await page.evaluate(() => document.querySelector('.toast')?.textContent || '');
  await page.getByRole('button', { name: '压缩较早历史' }).click();
  await waitFor(page, async before => {
    const state = await window.seekie.load(), summary = state.conversations[0].branches.some(b => b.summary);
    const toast = document.querySelector('.toast')?.textContent || '';
    return summary ? 'summary' : toast && toast !== before ? `error: ${toast}` : false;
  }, toastBeforeCompression);
  const chatStateAfterCompression = await page.evaluate(async () => ({ summaries: (await window.seekie.load()).conversations[0].branches.filter(b => b.summary).length, toast: document.querySelector('.toast')?.textContent }));
  assert.ok(chatStateAfterCompression.summaries, chatStateAfterCompression.toast || 'no summary was persisted');
  const chatCompression = calls.filter(c => c.path === '/v1/chat/completions' && c.data.messages?.[0]?.content.includes('如果内容涉及创意写作')).at(-1);
  assert.equal(chatCompression.data.max_completion_tokens, 50_000);
  for (const heading of ['## 世界观规则', '## 最近风格样本', '最近 1～2 段风格样本可保留原文']) assert.ok(chatCompression.data.messages[0].content.includes(heading), `compression prompt should contain ${heading}`);
  await page.screenshot({ path: join(directory, 'desktop.png') });
  for (const protocol of ['responses','anthropic','gemini']) {
    console.log('stage: protocol', protocol);
    const expectedCount = await page.evaluate(async () => (await window.seekie.load()).conversations.length + 1);
    await page.getByRole('button', { name: /新建对话/ }).first().click();
    await waitFor(page, async expected => (await window.seekie.load()).conversations.length === expected, expectedCount);
    const modelId = await page.evaluate(async protocol => (await window.seekie.load()).settings.models.find(m => m.name === '模拟 ' + protocol).id, protocol);
    await pickModel(page, `模拟 ${protocol}`);
    // Switching a model records it straight away, before any answer exists.
    assert.equal(await page.evaluate(async id => (await window.seekie.load()).settings.recentModels.includes(id), modelId), true, `切换到 ${protocol} 就应记入最近使用`);
    if (protocol === 'gemini') {
      await page.getByRole('combobox', { name: '思考等级' }).selectOption('high');
      await page.evaluate(async () => { const s = await window.seekie.load(); s.settings.titleModel = ''; await window.seekie.save(s); window.dispatchEvent(new Event('seekie-reload')); });
    }
    if (protocol === 'responses' || protocol === 'gemini') { await page.locator('input[type=file]').setInputFiles({ name: 'fixture.png', mimeType: 'image/png', buffer: await page.screenshot({ type: 'png' }) }); await page.locator('.draft-attachments img').waitFor(); }
    await input.fill(`测试 ${protocol} 协议`); await page.getByTitle('发送消息', { exact: true }).click();
    await page.getByTitle('停止生成', { exact: true }).waitFor({ state: 'hidden' });
    await page.locator('.message.assistant .message-content').waitFor();
    // 各协议的思考摘要都应出现在回答的推理卡片里。
    const summary = page.locator('.message.assistant').last().locator('.thinking');
    if (protocol === 'gemini') {
      // 原生搜索的卡片要在工具名后面显示查询词，收起时也能看出搜的是什么。
      assert.equal(await page.locator('.message.assistant').last().locator('.tool-card .tool-query').innerText(), 'Electron docs', '搜索工具卡片应显示查询词');
    }
    if (protocol === 'responses') {
      assert.equal(await summary.count(), 1, 'Responses 协议应显示思考摘要卡片');
      assert.match(await summary.textContent(), /推理摘要来自模拟服务。/, '思考摘要内容应来自 response.reasoning_summary_text.delta');
      assert.match(await summary.textContent(), /思维链原文。/, 'DeepSeek 的 response.reasoning_text.delta 也应被读成思考内容');
      // store 省略时 OpenAI 默认存服务端并且不把思考内容交回来，摘要就无从显示。
      const responsesCall = calls.filter(c => c.path === '/v1/responses').at(-1);
      assert.equal(responsesCall.data.store, false, 'Responses 请求应显式关闭 store，否则思考摘要拿不到');
      assert.equal(responsesCall.data.include, undefined, '不必请求用不到的 encrypted_content');
    }
    await waitFor(page, async protocol => { const s = await window.seekie.load(); return s.conversations.some(c => c.messages.some(m => m.role === 'user' && m.text === `测试 ${protocol} 协议`) && c.messages.some(m => m.role === 'assistant' && m.status === 'complete') && c.titleState === 'done'); }, protocol, { timeout: 10000 });
    if (protocol === 'gemini') {
      for (let i = 0; i < 2; i++) { await input.fill(`Gemini 后续问题 ${i}`); await page.getByTitle('发送消息', { exact: true }).click(); await page.getByTitle('停止生成', { exact: true }).waitFor({ state: 'hidden' }); }
    }
    await page.getByRole('button', { name: '会话选项' }).click();
    if (protocol === 'gemini') await page.screenshot({ path: join(directory, 'gemini-options.png') });
    const compressionFixture = await lengthenActiveHistory(page); assert.ok(compressionFixture.userTurns >= 4); assert.equal(compressionFixture.persistedTurns, compressionFixture.userTurns);
    await page.getByRole('button', { name: '压缩较早历史' }).click();
    await waitFor(page, async () => { const s = await window.seekie.load(); return s.conversations.find(c => c.id === s.selectedId).branches.some(b => b.summary); });
    const compressionCall = calls.filter(c => {
      const prompt = c.data.instructions || c.data.system || c.data.systemInstruction?.parts?.[0]?.text || '';
      return prompt.includes('如果内容涉及创意写作') && (protocol === 'gemini' ? c.path.startsWith('/v1beta/models/') : c.path === (protocol === 'responses' ? '/v1/responses' : '/v1/messages'));
    }).at(-1);
    assert.ok(compressionCall, `${protocol} 应发送创意写作压缩提示词`);
    const outputLimit = protocol === 'gemini' ? compressionCall.data.generationConfig.maxOutputTokens : compressionCall.data[protocol === 'responses' ? 'max_output_tokens' : 'max_tokens'];
    assert.equal(outputLimit, 50_000, `${protocol} 压缩输出上限应为50k token`);
    await page.evaluate(async fixture => {
      const state = await window.seekie.load(), conversation = state.conversations.find(c => c.id === fixture.conversationId), branch = conversation.branches.find(b => b.id === fixture.branchId);
      branch.leafId = fixture.originalLeaf; await window.seekie.save(state); window.dispatchEvent(new Event('seekie-reload'));
    }, compressionFixture);
    await waitFor(page, async id => { const s = await window.seekie.load(), c = s.conversations.find(x => x.id === s.selectedId), b = c.branches.find(x => x.id === c.activeBranchId); return b.leafId === id; }, compressionFixture.originalLeaf);
    await waitFor(page, async id => [...document.querySelectorAll('.message.assistant')].at(-1)?.getAttribute('data-id') === id, compressionFixture.originalLeaf);
    assert.equal(await page.locator('.header-title small.model-label').innerText(), `模拟 ${protocol} | 本地模拟 ${protocol}`);
    assert.equal(await page.locator('.message.assistant .answer-meta').last().getAttribute('aria-label'), `查看回答详情：模拟 ${protocol}`);
    await assertUsageDetails(page, protocol === 'gemini' ? 72 : 60);
    // The in-app debug view must expose the outgoing request without ever exposing credentials.
    await page.locator('.message.assistant').last().getByRole('button', { name: '查看请求详情' }).click();
    const debugWindow = page.locator('.attachment-viewer-window');
    await debugWindow.waitFor();
    const debugText = await debugWindow.innerText();
    assert.match(debugText, /第 1 次请求/);
    assert.match(debugText, /请求头/); assert.match(debugText, /请求体/);
    // 调试时还要看得到上游返回了什么，而不只是我们发出去的。
    assert.match(debugText, /响应内容/, '请求详情应显示上游返回的内容');
    assert.ok(debugText.includes('这是本地模拟 API 的回答'), `响应内容应含上游原文，实际：${debugText.slice(0, 400)}`);
    // 请求体与响应内容默认折叠，但借 ::details-content 露出开头几行，不必展开就能看出内容形状。
    const debugBlocks = debugWindow.locator('.debug-block');
    assert.ok(await debugBlocks.count() >= 2, `请求体与响应内容应各自可折叠，实际 ${await debugBlocks.count()} 个`);
    const bodyBlock = debugWindow.locator('.debug-block', { hasText: '请求体' }).first();
    assert.equal(await bodyBlock.evaluate(el => el.hasAttribute('open')), false, '请求体默认折叠');
    // 裁切发生在 ::details-content 这个伪元素盒上，子元素的布局高度仍是全文——所以量 <details>
    // 自身的高度，它才是视觉上真正占掉的那一截。
    const blockHeight = el => el.evaluate(e => Math.round(e.getBoundingClientRect().height));
    const summaryHeight = await bodyBlock.locator('summary').evaluate(e => Math.round(e.getBoundingClientRect().height));
    const collapsedHeight = await blockHeight(bodyBlock);
    assert.ok(collapsedHeight > summaryHeight + 20, `折叠时应仍露出内容开头几行：块高 ${collapsedHeight} 摘要高 ${summaryHeight}`);
    await bodyBlock.locator('summary').click();
    assert.equal(await bodyBlock.evaluate(el => el.hasAttribute('open')), true, '点击标题应展开');
    const expandedHeight = await blockHeight(bodyBlock);
    assert.ok(expandedHeight > collapsedHeight * 2, `展开后应显示完整内容：${expandedHeight} vs ${collapsedHeight}`);
    // 请求头与请求体都按 JSON 着色，而且键名与字符串值必须是两种颜色——原本两者同为绿色，
    // 整段 JSON 看上去跟没高亮一样。
    const headerCode = debugWindow.locator('code.language-json').first();
    assert.equal(await debugWindow.locator('code.language-json').count(), 2, '请求头与请求体各自应是一个 json 代码块');
    const jsonColors = await headerCode.evaluate(el => {
      const key = el.querySelector('.hljs-attr'), str = el.querySelector('.hljs-string');
      return { key: key ? getComputedStyle(key).color : '', str: str ? getComputedStyle(str).color : '' };
    });
    assert.ok(jsonColors.key && jsonColors.str, `请求头里应同时有键名与字符串：${JSON.stringify(jsonColors)}`);
    assert.notEqual(jsonColors.key, jsonColors.str, `键名与字符串值应是两种颜色：${jsonColors.key} vs ${jsonColors.str}`);
    const bodyColors = await bodyBlock.locator('code.language-json').evaluate(el => {
      const key = el.querySelector('.hljs-attr'), str = el.querySelector('.hljs-string');
      return { key: key ? getComputedStyle(key).color : '', str: str ? getComputedStyle(str).color : '' };
    });
    assert.ok(bodyColors.key && bodyColors.str, `请求体里应同时有键名与字符串：${JSON.stringify(bodyColors)}`);
    assert.notEqual(bodyColors.key, bodyColors.str, `请求体的键名与字符串值应是两种颜色：${bodyColors.key} vs ${bodyColors.str}`);
    assert.ok(debugText.includes('••••••••'), '请求详情应显示掩码后的密钥');
    // Header names may contain "secret"; what must never appear is the credential value itself.
    assert.ok(!debugText.includes('Bearer fixture-secret'), '请求详情不得泄露 API Key 的值');
    assert.ok(!debugText.includes('"header-secret"'), '请求详情不得泄露自定义请求头的值');
    await page.screenshot({ path: join(directory, `debug-${protocol}.png`) });
    await page.keyboard.press('Escape');
    await debugWindow.waitFor({ state: 'hidden' });
    console.log('stage: protocol complete', protocol);
  }
  // 图片附件的处理：长边缩到 1280、压成 WebP；小于 50KB 的与动图原样保留。
  const buildGif = (frames, padding = 0) => {
    const parts = [Buffer.from('GIF89a', 'latin1'), Buffer.from([0x10, 0, 0x10, 0, 0, 0, 0])];
    if (padding) {
      parts.push(Buffer.from([0x21, 0xff]));                 // Application Extension
      let left = padding;
      while (left > 0) { const n = Math.min(255, left); parts.push(Buffer.from([n]), Buffer.alloc(n, 0x41)); left -= n; }
      parts.push(Buffer.from([0x00]));
    }
    const frame = () => Buffer.concat([Buffer.from([0x2c, 0, 0, 0, 0, 0x10, 0, 0x10, 0, 0]), Buffer.from([0x02, 0x02, 0x44, 0x01, 0x00])]);
    for (let i = 0; i < frames; i++) parts.push(frame());
    parts.push(Buffer.from([0x3b]));
    return Buffer.concat(parts);
  };
  const draftImage = async () => await page.locator('.draft-attachments img').first().evaluate(el => {
    const src = el.getAttribute('src') || '', comma = src.indexOf(',');
    return { mime: /^data:([^;,]+)/.exec(src)?.[1] || '', bytes: comma < 0 ? 0 : Math.floor((src.length - comma - 1) * 3 / 4), width: el.naturalWidth, height: el.naturalHeight };
  });
  const upload = async (name, mimeType, buffer) => {
    await page.locator('input[type=file]').setInputFiles({ name, mimeType, buffer });
    await page.locator(`.draft-attachments img[alt="${name}"]`).waitFor();
  };
  // 一张长边超过 1280 的图：压成 WebP，尺寸缩到 1280 以内。
  const bigPng = Buffer.from(await page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 1400; canvas.height = 140;
    const ctx = canvas.getContext('2d'), image = ctx.createImageData(canvas.width, canvas.height);
    for (let i = 0; i < image.data.length; i += 4) { image.data[i] = Math.random() * 256; image.data[i + 1] = Math.random() * 256; image.data[i + 2] = Math.random() * 256; image.data[i + 3] = 255; }
    ctx.putImageData(image, 0, 0);
    const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
    return await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(String(fr.result).split(',')[1]); fr.readAsDataURL(blob); });
  }), 'base64');
  assert.ok(bigPng.length > 50 * 1024, `测试用图必须大于 50KB 才走压缩路径，实际 ${bigPng.length}`);
  await upload('big.png', 'image/png', bigPng);
  const big = await draftImage();
  assert.equal(big.mime, 'image/webp', '大图应压成 WebP');
  assert.ok(big.bytes < bigPng.length, `压缩后应更小：${big.bytes} vs ${bigPng.length}`);
  assert.ok(Math.max(big.width, big.height) <= 1280, `长边应不超过 1280，实际 ${big.width}×${big.height}`);
  await page.getByTitle('移除附件', { exact: true }).first().click();
  // 小图不压：原样保留，mime 也不变。
  const smallPng = Buffer.from(await page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 12; canvas.height = 8;
    const ctx = canvas.getContext('2d'); ctx.fillStyle = '#4488cc'; ctx.fillRect(0, 0, 12, 8);
    const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
    return await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(String(fr.result).split(',')[1]); fr.readAsDataURL(blob); });
  }), 'base64');
  assert.ok(smallPng.length < 50 * 1024, '小图必须小于 50KB 才走原样路径');
  await upload('small.png', 'image/png', smallPng);
  assert.equal((await draftImage()).mime, 'image/png', '小于 50KB 的图不压缩');
  await page.getByTitle('移除附件', { exact: true }).first().click();
  // 动图原样保留：DeepSeek、Qwen3+ 只读第一帧，转成静态图就白转了。
  await upload('motion.gif', 'image/gif', buildGif(2, 60 * 1024));
  assert.equal((await draftImage()).mime, 'image/gif', '动图应原样保留');
  await page.getByTitle('移除附件', { exact: true }).first().click();
  // 静态 GIF 没有帧的问题，照常压成 WebP。
  await upload('still.gif', 'image/gif', buildGif(1, 60 * 1024));
  assert.equal((await draftImage()).mime, 'image/webp', '静态 GIF 应压成 WebP');
  await page.getByTitle('移除附件', { exact: true }).first().click();
  // The finished answer promoted its model to the front, and a new chat now starts from it.
  const resume = await page.evaluate(async () => (await window.seekie.load()).selectedId);
  const geminiModel = await page.evaluate(async () => (await window.seekie.load()).settings.models.find(m => m.name === '模拟 gemini').id);
  assert.equal(await page.evaluate(async () => (await window.seekie.load()).settings.recentModels[0]), geminiModel, '回答跑完后应把它的模型置顶');
  const chatCount = await page.evaluate(async () => (await window.seekie.load()).conversations.length);
  await page.getByRole('button', { name: /新建对话/ }).first().click();
  await waitFor(page, async expected => (await window.seekie.load()).conversations.length === expected, chatCount + 1);
  const throwaway = [await page.evaluate(async () => (await window.seekie.load()).selectedId)];
  const activeModel = async () => await page.evaluate(async () => { const s = await window.seekie.load(), c = s.conversations.find(item => item.id === s.selectedId); return c.branches.find(b => b.id === c.activeBranchId).config.modelId; });
  assert.equal(await activeModel(), geminiModel, '新对话应接着最近使用过的模型');
  // Turning the preference off sends new chats back to the configured default model.
  await page.evaluate(async () => { const s = await window.seekie.load(); s.settings.useRecentModel = false; await window.seekie.save(s); window.dispatchEvent(new Event('seekie-reload')); });
  await page.getByRole('button', { name: /新建对话/ }).first().click();
  await waitFor(page, async expected => (await window.seekie.load()).conversations.length === expected, chatCount + 2);
  throwaway.push(await page.evaluate(async () => (await window.seekie.load()).selectedId));
  assert.equal(await activeModel(), await page.evaluate(async () => (await window.seekie.load()).settings.defaultModel), '关闭开关后新对话回到默认聊天模型');
  // 停用默认模型所属的连接之后，新对话不能静默地开在它上面，而且它要从模型选择器里消失。
  const stopped = await page.evaluate(async () => {
    const s = await window.seekie.load();
    const model = s.settings.models.find(m => m.id === s.settings.defaultModel);
    const connection = s.settings.connections.find(c => c.id === model.connectionId);
    s.settings.connections.forEach(c => { if (c.id === connection.id) c.disabled = true; });
    await window.seekie.save(s); window.dispatchEvent(new Event('seekie-reload'));
    return { modelId: model.id, connectionId: connection.id, label: `${model.name} | ${connection.name}` };
  });
  const beforeNewChat = await page.evaluate(async () => (await window.seekie.load()).selectedId);
  // 先等渲染进程真正重新载入设置：模型选择器是渲染进程状态的投影，看不到被停用的模型就说明
  // 状态已经更新。否则紧接着建的新对话仍会用旧状态里的模型。
  await page.getByRole('button', { name: '聊天模型' }).first().click();
  await page.locator('.model-select-popover').waitFor();
  assert.equal(await page.locator('.model-select-popover').getByRole('option', { name: stopped.label }).count(), 0, `停用连接的模型不应出现在选择器中：${stopped.label}`);
  await page.keyboard.press('Escape');
  await page.locator('.model-select-popover').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: /新建对话/ }).first().click();
  await waitFor(page, async expected => (await window.seekie.load()).conversations.length === expected, chatCount + 3);
  // 会话数够了不代表选中项已经切过去：选中还停在旧会话上时读到的仍是旧模型，会偶发失败。
  await waitFor(page, async previous => (await window.seekie.load()).selectedId !== previous, beforeNewChat);
  throwaway.push(await page.evaluate(async () => (await window.seekie.load()).selectedId));
  assert.notEqual(await activeModel(), stopped.modelId, '停用连接后新对话不应继续开在它的模型上');
  await page.getByRole('button', { name: '聊天模型' }).first().click();
  await page.locator('.model-select-popover').waitFor();
  assert.equal(await page.locator('.model-select-popover').getByRole('option', { name: stopped.label }).count(), 0, `停用连接的模型不应出现在选择器中：${stopped.label}`);
  await page.keyboard.press('Escape');
  await page.locator('.model-select-popover').waitFor({ state: 'hidden' });
  await page.evaluate(async connectionId => { const s = await window.seekie.load(); s.settings.connections.forEach(c => { if (c.id === connectionId) c.disabled = false; }); await window.seekie.save(s); window.dispatchEvent(new Event('seekie-reload')); }, stopped.connectionId);
  // 连接勾选"gpt 自动使用 Responses"后，gpt-数字* 的模型要改走 Responses 协议。
  const gptSwitch = await page.evaluate(async () => {
    const s = await window.seekie.load();
    const chat = s.settings.connections.find(c => c.protocol === 'chat');
    const model = { id: 'gpt-fixture', connectionId: chat.id, name: 'gpt-fixture', model: 'gpt-4o', contextWindow: 128000, maxOutput: 4096, vision: false, tools: false, nativeSearch: false, reasoning: 'none', efforts: [], temperature: false };
    s.settings.models.push(model);
    chat.responsesForGpt = true;
    await window.seekie.save(s); window.dispatchEvent(new Event('seekie-reload'));
    return { modelId: model.id, connectionId: chat.id };
  });
  await page.getByRole('button', { name: /新建对话/ }).first().click();
  await waitFor(page, async expected => (await window.seekie.load()).conversations.length === expected, chatCount + 4);
  throwaway.push(await page.evaluate(async () => (await window.seekie.load()).selectedId));
  await page.evaluate(async modelId => { const s = await window.seekie.load(), c = s.conversations.find(x => x.id === s.selectedId), b = c.branches.find(x => x.id === c.activeBranchId); b.config.modelId = modelId; await window.seekie.save(s); window.dispatchEvent(new Event('seekie-reload')); }, gptSwitch.modelId);
  await waitFor(page, async id => { const s = await window.seekie.load(), c = s.conversations.find(x => x.id === s.selectedId), b = c.branches.find(x => x.id === c.activeBranchId); return b.config.modelId === id; }, gptSwitch.modelId);
  const callsBeforeGpt = calls.length;
  await input.fill('gpt 走哪条协议？'); await page.getByTitle('发送消息', { exact: true }).click();
  // 调用记录留在 Node 侧的模拟服务器里，页面里读不到，所以在这里轮询。
  for (let i = 0; i < 80 && !calls.slice(callsBeforeGpt).some(c => c.path === '/v1/responses'); i++) await new Promise(resolve => setTimeout(resolve, 250));
  assert.ok(calls.slice(callsBeforeGpt).some(c => c.path === '/v1/responses' && c.data.model === 'gpt-4o'), 'gpt 模型应改走 Responses 协议');
  assert.ok(!calls.slice(callsBeforeGpt).some(c => c.path === '/v1/chat/completions'), '该次请求不应再走 Chat Completions');
  await page.evaluate(async fixture => { const s = await window.seekie.load(); s.settings.connections.forEach(c => { if (c.id === fixture.connectionId) c.responsesForGpt = false; }); s.settings.models = s.settings.models.filter(m => m.id !== fixture.modelId); await window.seekie.save(s); window.dispatchEvent(new Event('seekie-reload')); }, gptSwitch);
  // Leave the app on the conversation the following stages expect, and drop the two throwaway chats
  // so the final conversation count still means "no extra conversation leaked".
  await page.evaluate(async payload => { const s = await window.seekie.load(); s.conversations = s.conversations.filter(c => !payload.drop.includes(c.id)); s.selectedId = payload.keep; s.settings.useRecentModel = true; await window.seekie.save(s); window.dispatchEvent(new Event('seekie-reload')); }, { keep: resume, drop: throwaway });
  await waitFor(page, async id => { const s = await window.seekie.load(); return s.selectedId === id && s.conversations.length === 4; }, resume);
  // Right click menus, and the timestamp shown on user messages.
  await page.locator(`.conversation-item[data-id="${resume}"]`).click({ button: 'right' });
  const listMenu = page.locator('.conversation-popover');
  await listMenu.waitFor();
  const listMenuText = await listMenu.innerText();
  assert.match(listMenuText, /重命名/); assert.match(listMenuText, /删除会话/);
  await page.keyboard.press('Escape'); await listMenu.waitFor({ state: 'hidden' });
  await page.locator('.message.assistant').last().click({ button: 'right' });
  const messageMenu = page.locator('.message-context-menu');
  await messageMenu.waitFor();
  const messageMenuText = await messageMenu.innerText();
  assert.match(messageMenuText, /复制正文（Markdown）/); assert.match(messageMenuText, /重新生成并保留旧回答/); assert.match(messageMenuText, /查看请求详情/);
  await page.screenshot({ path: join(directory, 'message-context-menu.png') });
  await page.keyboard.press('Escape'); await messageMenu.waitFor({ state: 'hidden' });
  assert.match(await page.locator('.message.user .message-time').last().innerText(), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  console.log('stage: context menus');
  console.log('stage: sidebar multi select');
  // 侧栏多选：从右键菜单进入，勾两条一次性对话，用底部的批量按钮归档、取消归档、删除。
  // 结束时数量和归档状态都回到原样，后面的重启阶段照旧面对 4 条会话。
  const batchBefore = await page.evaluate(async () => (await window.seekie.load()).conversations.map(c => c.id));
  const batchOrigin = await page.evaluate(async () => (await window.seekie.load()).selectedId);
  await page.getByRole('button', { name: /新建对话/ }).first().click();
  await page.getByRole('button', { name: /新建对话/ }).first().click();
  // 新建对话本身会切会话，所以「不该换」的基线取建完之后那一次，而不是本阶段开始前。
  const batchKeep = await page.evaluate(async () => (await window.seekie.load()).selectedId);
  const batchIds = await page.evaluate(async ({ before }) => (await window.seekie.load()).conversations.map(c => c.id).filter(id => !before.includes(id)), { before: batchBefore });
  assert.equal(batchIds.length, 2, '应当刚建出两条一次性对话');
  const batchMenu = page.locator('.conversation-popover'), batchActions = page.locator('.selection-action');
  const rowOf = id => page.locator(`.conversation-item[data-id="${id}"]`);
  // 计数与全选共用一个按钮，所以按节点取，别靠 innerText 里的空白拼接。
  const selectionLabel = () => page.locator('.selection-count').evaluate(el => ({ action: el.firstChild.textContent.trim(), count: el.querySelector('i').textContent.trim() }));
  await rowOf(batchIds[0]).click({ button: 'right' });
  await batchMenu.waitFor();
  const batchMenuItems = (await batchMenu.innerText()).split('\n').map(text => text.trim()).filter(Boolean);
  const archivedAt = batchMenuItems.indexOf('归档'), multiAt = batchMenuItems.indexOf('多选');
  assert.ok(archivedAt >= 0 && multiAt === archivedAt + 1, `多选应紧跟在归档下面，实际菜单：${batchMenuItems.join(' / ')}`);
  assert.equal(batchMenuItems[multiAt + 1], '删除会话', '多选插在归档与删除之间');
  await batchMenu.getByRole('menuitem', { name: '多选' }).click();
  await batchMenu.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.conversation-check').count(), await page.locator('.conversation-item').count(), '每一行左边都该换成复选框');
  assert.equal(await rowOf(batchIds[0]).locator('.conversation-check').isChecked(), true, '从谁那里进入多选就先勾上谁');
  // 多选时点整行就是勾选，不是切会话：连着点列表时不该被换来换去。
  await rowOf(batchIds[1]).locator('.conversation-select').click();
  assert.equal(await rowOf(batchIds[1]).locator('.conversation-check').isChecked(), true);
  assert.equal((await selectionLabel()).count, '已选 2');
  assert.equal(await page.evaluate(async () => (await window.seekie.load()).selectedId), batchKeep, '多选里点行不该换掉当前会话');
  // 多选时右键：菜单要针对选中项，而且文案带条数——「删除」在两种作用域下长得一样最容易出事。
  await rowOf(batchIds[1]).click({ button: 'right' });
  await batchMenu.waitFor();
  const batchSelectionMenu = await batchMenu.innerText();
  assert.match(batchSelectionMenu, /删除选中的 2 个对话/, `多选右键应针对选中项：${batchSelectionMenu}`);
  assert.match(batchSelectionMenu, /归档选中的 2 个对话/, '归档同样要写明作用域');
  assert.match(batchSelectionMenu, /取消多选/, '多选菜单里要能直接退出');
  assert.doesNotMatch(batchSelectionMenu, /重命名/, '选中两条以上时不该出现单条动作');
  await page.keyboard.press('Escape'); await batchMenu.waitFor({ state: 'hidden' });
  // 右键一条没勾上的行：先变成唯一选中，菜单随之退化成单条语义。
  await rowOf(batchBefore[0]).click({ button: 'right' });
  await batchMenu.waitFor();
  const batchSingleMenu = await batchMenu.innerText();
  assert.match(batchSingleMenu, /重命名/, '只剩一条时单条动作应该回来');
  assert.match(batchSingleMenu, /删除选中的 1 个对话/, `单条时也要写明条数：${batchSingleMenu}`);
  assert.equal((await selectionLabel()).count, '已选 1', '右键未勾选的行应把它变成唯一选中');
  await page.keyboard.press('Escape'); await batchMenu.waitFor({ state: 'hidden' });
  // 恢复成两条勾选，后面继续走批量归档／删除。
  await rowOf(batchBefore[0]).locator('.conversation-check').click();
  await rowOf(batchIds[0]).click();
  await rowOf(batchIds[1]).click();
  assert.equal((await selectionLabel()).count, '已选 2');
  assert.deepEqual((await batchActions.allInnerTexts()).map(text => text.trim()), ['归档', '删除'], '列表底部就是这两个按钮');
  assert.equal(await page.locator('.sidebar-bottom .settings-entry').count(), 0, '批量操作时底部那两行让位');
  // Esc 退出多选，再进来一次准备批量归档。
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.conversation-check').count(), 0, 'Esc 应退出多选');
  await rowOf(batchIds[0]).click({ button: 'right' });
  await batchMenu.getByRole('menuitem', { name: '多选' }).click();
  await rowOf(batchIds[1]).locator('.conversation-select').click();
  await batchActions.first().click();
  await waitFor(page, async ids => { const s = await window.seekie.load(); return ids.every(id => s.conversations.find(c => c.id === id)?.archived === true); }, batchIds);
  assert.equal(await page.locator('.conversation-check').count(), 0, '批量操作完成后退出多选');
  assert.equal(await page.locator('.sidebar-bottom .settings-entry').count(), 2, '底部恢复成已归档与设置');
  await page.locator('.archive-entry').click();
  assert.equal(await page.locator('.conversation-item').count(), 2, '归档视图里应正好是这两条');
  await rowOf(batchIds[0]).click({ button: 'right' });
  await batchMenu.getByRole('menuitem', { name: '多选' }).click();
  await rowOf(batchIds[1]).locator('.conversation-select').click();
  assert.equal((await selectionLabel()).count, '已选 2');
  assert.equal((await batchActions.first().innerText()).trim(), '取消归档', '归档视图里批量按钮要反过来，不能是个空操作');
  await batchActions.first().click();
  await waitFor(page, async ids => { const s = await window.seekie.load(); return ids.every(id => s.conversations.find(c => c.id === id)?.archived === false); }, batchIds);
  assert.equal((await page.locator('.sidebar-empty').innerText()).trim(), '暂无已归档对话', '取消归档后归档视图就空了');
  // 列表空着的时候「多选」只会给出一排禁用按钮，所以那种空白处不弹菜单。
  await page.locator('.conversation-list').click({ button: 'right', position: { x: 130, y: 400 } });
  assert.equal(await batchMenu.count(), 0, '空列表的空白处不该弹菜单');
  await page.locator('.archive-entry').click();
  assert.equal((await page.locator('.local-badge').first().innerText()).trim(), '0', '归档计数回到 0');
  // 撤销删除要连带留下附件与请求记录，先给两条一次性会话之一挂上「只有它引用」的附件，并留下一条
  // 请求记录。附件走整份保存写进磁盘，请求记录照应用自己的格式摆一个文件：这里只查它在不在。
  const ghost = await page.evaluate(async id => {
    const s = await window.seekie.load(), c = s.conversations.find(x => x.id === id);
    const branch = c.branches.find(b => b.id === c.activeBranchId);
    const messageId = crypto.randomUUID(), attachmentId = crypto.randomUUID();
    c.messages.push({ id: messageId, parentId: branch.leafId, role: 'user', text: '撤销窗口测试', reasoning: '', attachments: [{ id: attachmentId, name: 'ghost.txt', mime: 'text/plain', size: 15, data: `data:text/plain;base64,${btoa('undo window fixture')}` }], tools: [], sources: [], status: 'complete', created: Date.now() });
    branch.leafId = messageId;
    await window.seekie.save(s);
    window.dispatchEvent(new Event('seekie-reload'));
    return { messageId, attachmentId };
  }, batchIds[1]);
  const ghostAttachment = join(directory, 'attachments', `${ghost.attachmentId}.txt`), ghostRecord = join(directory, 'requests', `${ghost.messageId}.json`);
  mkdirSync(join(directory, 'requests'), { recursive: true });
  writeFileSync(ghostRecord, JSON.stringify([{ id: crypto.randomUUID(), at: Date.now(), kind: 'user', label: '撤销窗口测试', model: 'mock', status: 200, durationMs: 1 }]));
  await waitFor(page, async id => (await window.seekie.load()).conversations.find(c => c.id === id)?.messages.length === 1, batchIds[1]);
  assert.ok(existsSync(ghostAttachment), '附件内容应已经写进磁盘');

  // 批量删除：先确认「取消确认框」什么都不动、模式与勾选都还在；再两条一起删掉，本阶段结束时
  // 会话数量与归档状态都回到原样。删掉的是当前会话，所以还要看着选择被交还给剩下那条。
  await rowOf(batchIds[0]).click({ button: 'right' });
  await batchMenu.getByRole('menuitem', { name: '多选' }).click();
  // 全选只勾这一列现在看得见的（原来 4 条 + 两条一次性会话），再点一次是清空，模式本身不退出。
  assert.equal((await selectionLabel()).action, '全选'); assert.equal((await selectionLabel()).count, '已选 1');
  await page.locator('.selection-count').click();
  assert.equal(await page.locator('.conversation-item .conversation-check:checked').count(), await page.locator('.conversation-item').count(), '全选该把这一列都勾上');
  assert.equal((await selectionLabel()).count, '已选 6'); assert.equal((await selectionLabel()).action, '清空');
  // 这条栏是全靠侧栏宽度排的，最宽的一档（「清空 已选 6」加两个动作按钮）也不该溢出。
  assert.equal(await page.locator('.sidebar-selection').evaluate(el => el.scrollWidth - el.clientWidth), 0, '全选加两个批量按钮要挤得进侧栏');
  await page.locator('.selection-count').click();
  assert.equal(await page.locator('.conversation-item .conversation-check:checked').count(), 0, '再点一次清空勾选');
  assert.equal(await page.locator('.conversation-check').count(), await page.locator('.conversation-item').count(), '清空只该去掉勾，不该退出多选');
  // 列表空白处的右键：想开始批量操作时不必先瞄准某一行。菜单里只有「多选 / 取消多选」那一项，
  // 点它不动已勾选项。取行下方 18px 那个点，避开行自己的右键。
  const blankList = await page.locator('.conversation-list').boundingBox(), blankRows = await page.locator('.conversation-rows').boundingBox();
  assert.ok(blankList && blankRows, '侧栏列表容器应在');
  const blankSpot = { x: 130, y: Math.max(12, Math.min(blankList.height - 12, blankRows.y + blankRows.height - blankList.y + 18)) };
  await page.locator('.conversation-list').click({ button: 'right', position: blankSpot });
  await batchMenu.waitFor();
  assert.deepEqual((await batchMenu.innerText()).split('\n').map(text => text.trim()).filter(Boolean), ['取消多选'], '多选开着时空白处只给“取消多选”');
  await batchMenu.getByRole('menuitem', { name: '取消多选' }).click();
  await batchMenu.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.conversation-check').count(), 0, '空白处点“取消多选”退出模式');
  await page.locator('.conversation-list').click({ button: 'right', position: blankSpot });
  await batchMenu.waitFor();
  assert.deepEqual((await batchMenu.innerText()).split('\n').map(text => text.trim()).filter(Boolean), ['多选'], '没开多选时空白处只给“多选”');
  await batchMenu.getByRole('menuitem', { name: '多选' }).click();
  await batchMenu.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.conversation-check').count(), await page.locator('.conversation-item').count(), '空白处进入多选：每行都换成复选框');
  assert.equal((await selectionLabel()).count, '已选 0', '从空白处进入不该顺手勾上谁');
  await rowOf(batchIds[0]).locator('.conversation-select').click();
  await rowOf(batchIds[1]).locator('.conversation-select').click();
  acceptDialogs = false;
  await batchActions.nth(1).click();
  await page.waitForTimeout(300);
  assert.ok(await page.evaluate(async ids => { const s = await window.seekie.load(); return ids.every(id => s.conversations.some(c => c.id === id)); }, batchIds), '取消确认框后不该删任何东西');
  assert.equal(await page.locator('.conversation-check').count(), await page.locator('.conversation-item').count(), '取消确认框后仍留在多选里，勾选别丢');
  acceptDialogs = true;
  await batchActions.nth(1).click();
  await waitFor(page, async ids => { const s = await window.seekie.load(); return ids.every(id => !s.conversations.some(c => c.id === id)) && s.conversations.length === 4; }, batchIds);
  assert.equal(await page.locator('.conversation-check').count(), 0, '删除完成后退出多选');
  assert.equal((await page.locator('.conversation-item').count()), 4, '剩下的就是原来那 4 条');
  // 撤销窗口里什么都还没真删：附件文件和请求记录都该在，提示条上那个按钮点得动。
  assert.ok(existsSync(ghostAttachment) && existsSync(ghostRecord), '撤销窗口没关掉前不该删掉附件与请求记录');
  assert.equal((await page.locator('.toast-action').innerText()).trim(), '撤销');
  // 撤销窗口不该被普通保存关掉：流式落盘、发消息、编辑都会走整份保存，删完紧接着就可能有一次。
  // 这条断言拦的是「12 秒可撤销」在下一次保存时悄悄失效——界面看着还能点，点了却没反应。
  await page.evaluate(async () => { await window.seekie.save(await window.seekie.load()); });
  await page.locator('.toast-action').click();
  await waitFor(page, async ids => { const s = await window.seekie.load(); return ids.every(id => s.conversations.some(c => c.id === id)) && s.conversations.length === 6; }, batchIds);
  assert.match(await page.locator('.toast').innerText(), /已恢复 2 个对话/);
  // 回来的是原样：消息还在，附件内容也还取得到（撤销不是把界面画回去、底下悄悄删了）。
  assert.ok(await page.evaluate(async ({ id, messageId, attachmentId }) => {
    const s = await window.seekie.load(), c = s.conversations.find(x => x.id === id);
    if (!c || c.messages[0]?.id !== messageId || c.messages[0].attachments[0]?.id !== attachmentId) return false;
    return (await window.seekie.attachment(attachmentId)) === `data:text/plain;base64,${btoa('undo window fixture')}`;
  }, { ...ghost, id: batchIds[1] }), '撤销后消息、附件与内容都该原样回来');
  assert.ok(existsSync(ghostRecord), '撤销回来的那条会话，请求记录不该被删过');
  // 再删一次并且不撤销：窗口自己关掉（15s）之后那次保存才真删，那时撤不回，文件也不该留着。
  await rowOf(batchIds[1]).click({ button: 'right' });
  await batchMenu.getByRole('menuitem', { name: '删除会话' }).click();
  await waitFor(page, async id => !(await window.seekie.load()).conversations.some(c => c.id === id), batchIds[1]);
  assert.ok(existsSync(ghostAttachment), '窗口还开着，附件文件不该被删');
  for (let deadline = Date.now() + 30000; Date.now() < deadline && (existsSync(ghostAttachment) || existsSync(ghostRecord)); ) await page.waitForTimeout(250);
  assert.ok(!existsSync(ghostAttachment) && !existsSync(ghostRecord), '撤销窗口关掉后，附件与请求记录才真被删掉');
  assert.equal(await page.evaluate(async () => await window.seekie.undoDelete()), false, '窗口关掉后就撤不回来了');
  assert.ok(await page.evaluate(async id => !(await window.seekie.load()).conversations.some(c => c.id === id), batchIds[1]), '撤不回时那条会话不该复活');
  // 剩下那条一次性会话也删掉，本阶段回到原样。
  await rowOf(batchIds[0]).click({ button: 'right' });
  await batchMenu.getByRole('menuitem', { name: '删除会话' }).click();
  await waitFor(page, async ids => { const s = await window.seekie.load(); return ids.every(id => !s.conversations.some(c => c.id === id)) && s.conversations.length === 4; }, batchIds);
  // 带撤销按钮的提示会比平时多留几秒，别让它在后面的阶段里挡住窗口中间。
  await page.locator('.toast .icon-button').click();
  await page.locator('.toast').waitFor({ state: 'hidden' });
  // 选择权交还给本阶段开始前的那条，后面的阶段都假定还停在它上面。
  await page.evaluate(async id => { const s = await window.seekie.load(); s.selectedId = id; await window.seekie.save(s); window.dispatchEvent(new Event('seekie-reload')); }, batchOrigin);
  await waitFor(page, async id => (await window.seekie.load()).selectedId === id, batchOrigin);
  saved = await page.evaluate(() => window.seekie.load());
  assert.equal(saved.conversations.length, 4);
  assert.equal(logs.length, 0, logs.join('\n'));
  assert.ok(saved.conversations.every(c => c.titleState === 'done'), '关闭前所有标题已完成');
  // With WAL enabled the newest writes live beside the database, so both files are searched.
  const db = Buffer.concat([readFileSync(join(directory,'chat.sqlite')), existsSync(join(directory,'chat.sqlite-wal')) ? readFileSync(join(directory,'chat.sqlite-wal')) : Buffer.alloc(0)]);
  // Header names are kept on purpose so the debug view can show what was sent; credential values
  // must never reach the file, whether through the state JSON, the normalised tables or the
  // persisted request records.
  assert.ok(!db.includes(Buffer.from('Bearer fixture-secret')), '数据库不得包含 API Key 的值');
  assert.ok(!db.includes(Buffer.from('"header-secret"')), '数据库不得包含自定义请求头的值');
  const messageCount = saved.conversations.reduce((n,c) => n+c.messages.length,0);
  // 重启前把窗口摆成「上次关在什么样子」：收掉大纲栏、改成 900×600、再最大化。这三件事都必须
  // 在重启后原样回来。900×600 是最小尺寸以上、又不会大过任何一块屏幕的值，免得断言跟着显示器变。
  console.log('stage: window layout before restart');
  const layoutSizeBefore = await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize());
  const outlineToggleBefore = page.locator('.icon-button[title="切换对话大纲"]');
  assert.equal(await page.locator('.outline').count(), 1, '到这里为止大纲栏应是打开的');
  await outlineToggleBefore.click();
  await page.locator('.outline').waitFor({ state: 'hidden' });
  await desktop.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.setSize(900, 600); window.maximize(); });
  await waitFor(page, async () => window.seekie.isWindowMaximized());
  await page.waitForTimeout(600);
  await desktop.close(); desktop = null;
  page = await launch();
  // 窗口布局是主进程自己恢复的，渲染层只负责大纲栏，所以两边的证据都要看到。
  await waitFor(page, async () => window.seekie.isWindowMaximized());
  const outlineToggleAfter = page.locator('.icon-button[title="切换对话大纲"]');
  assert.equal(await page.locator('.outline').count(), 0, '重启后大纲栏应保持关闭');
  assert.ok(!(await outlineToggleAfter.getAttribute('class') || '').includes('selected'), '顶栏开关不该显示选中态');
  assert.equal(await page.getByRole('button', { name: '还原窗口' }).count(), 1, '窗口控件应认得出这是最大化');
  // 最大化时量不到还原尺寸，所以先点还原：那一份才是用户上次留下的尺寸。
  await page.getByRole('button', { name: '还原窗口' }).click();
  for (let i = 0; i < 60; i++) {
    const current = await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize());
    if (Math.abs(current[0] - 900) <= 2 && Math.abs(current[1] - 600) <= 2) break;
    await page.waitForTimeout(100);
  }
  const layoutSizeAfter = await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize());
  assert.ok(Math.abs(layoutSizeAfter[0] - 900) <= 2 && Math.abs(layoutSizeAfter[1] - 600) <= 2, `重启后窗口尺寸应是上次关闭前的 900×600，实际 ${layoutSizeAfter.join('×')}`);
  // 后面的阶段仍按默认布局量尺寸，所以把窗口和大纲栏都放回去。顺序不能反：窄于 1150 px 时样式会
  // 直接藏掉大纲栏（`.outline { display: none }`），先恢复尺寸才量得到它。
  await desktop.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(size[0], size[1]), layoutSizeBefore);
  await page.waitForTimeout(200);
  await outlineToggleAfter.click();
  await page.locator('.outline').waitFor();
  assert.ok((await outlineToggleAfter.getAttribute('class') || '').includes('selected'), '重新打开后开关应显示选中态');
  console.log('stage: window layout restored');
  saved = await page.evaluate(() => window.seekie.load());
  await assertUsageDetails(page, 72);
  // Attachment bytes no longer travel with the state, so after a restart the picture can only come
  // from the on-demand fetch; a broken lazy path shows up here as an image without its payload.
  const restoredImage = page.locator('.message img').first();
  await restoredImage.waitFor();
  assert.match(await restoredImage.getAttribute('src') || '', /^data:image\//, '重启后图片必须仍能通过按需加载显示');
  const storedAttachment = saved.conversations.flatMap(c => c.messages).flatMap(m => m.attachments).find(a => a.mime.startsWith('image/'));
  assert.ok(storedAttachment, '测试数据里应当有图片附件');
  assert.equal(storedAttachment.data, '', '广播出去的状态不应再携带附件载荷');
  // Request records are persisted with the conversation, so they survive a restart too.
  await page.locator('.message.assistant').last().getByRole('button', { name: '查看请求详情' }).click();
  const restoredDebug = page.locator('.attachment-viewer-window');
  await restoredDebug.waitFor();
  const restoredText = await restoredDebug.innerText();
  assert.match(restoredText, /第 1 次请求/, '重启后仍应能查看请求记录');
  assert.match(restoredText, /请求体/);
  assert.ok(!restoredText.includes('Bearer fixture-secret'), '重启后的请求记录同样不得泄露密钥');
  await page.keyboard.press('Escape');
  await restoredDebug.waitFor({ state: 'hidden' });
  console.log('stage: request log persisted');
  const legacyFixture = await page.evaluate(async () => {
    const s = await window.seekie.load(), selectedId = s.selectedId;
    const c = structuredClone(s.conversations.find(c => c.id === selectedId));
    c.id = crypto.randomUUID(); c.title = '旧消息统计测试';
    for (const m of c.messages) if (m.usage) m.usage = { input: m.usage.input, output: m.usage.output };
    s.conversations.unshift(c); s.selectedId = c.id;
    await window.seekie.save(s); window.dispatchEvent(new Event('seekie-reload')); return { id: c.id, selectedId };
  });
  await page.locator('.header-title > span').getByText('旧消息统计测试', { exact: true }).waitFor();
  const legacyTrigger = page.locator('.message.assistant').last().getByRole('button', { name: /^查看回答详情：/ });
  await legacyTrigger.click();
  // 缺字段一律显示 --；若这条回答带工具，会多一行"输入（工具结果）"，它有值不占 -- 计数，
  // 但会把输出之后的 dd 往后挪一位，所以按工具行是否出现来对齐索引。
  await waitFor(page, () => [...document.querySelectorAll('.usage-details dd')].filter(el => el.textContent === '--').length === 5);
  const legacyOffset = await page.getByRole('tooltip').locator('dt').filter({ hasText: '输入（工具结果）' }).count();
  const legacyDds = await page.getByRole('tooltip').locator('dd').allTextContents();
  assert.deepEqual(legacyDds.slice(3 + legacyOffset), ['--','--','--','--']);
  assert.equal(legacyDds[1], '--');
  await page.keyboard.press('Escape');
  await page.evaluate(async fixture => { const s = await window.seekie.load(); s.conversations = s.conversations.filter(c => c.id !== fixture.id); s.selectedId = fixture.selectedId; await window.seekie.save(s); window.dispatchEvent(new Event('seekie-reload')); }, legacyFixture);
  assert.equal(saved.conversations.reduce((n,c) => n+c.messages.length,0), messageCount);
  assert.equal(saved.settings.connections[0].apiKey, '••••••••');
  assert.equal(saved.settings.connections[0].headers['x-fixture-secret'], '••••••••');
  const credentialsPath = join(directory, 'credentials.json');
  const credentials = JSON.parse(readFileSync(credentialsPath, 'utf8'));
  assert.equal(credentials.secrets[saved.settings.connections[0].id], 'fixture-secret');
  assert.equal(credentials.secrets.firecrawl, 'firecrawl-fixture-secret');
  assert.equal(credentials.secrets.anysearch, 'anysearch-fixture-secret');
  assert.equal(credentials.secrets.deepseek, 'deepseek-fixture-secret', 'DeepSeek 搜索密钥应写入凭据文件');
  assert.equal(saved.settings.firecrawlKey, '••••••••'); assert.equal(saved.settings.anysearchKey, '••••••••'); assert.equal(saved.settings.deepseekKey, '••••••••', 'DeepSeek 密钥离开主进程前必须被掩码');
  assert.equal(statSync(credentialsPath).mode & 0o777, 0o600);
  await page.evaluate(async () => { const s = await window.seekie.load(); await window.seekie.test(s.settings.connections[0]); });
  assert.equal(lastAuthorization, 'Bearer fixture-secret');
  const nativeRequest = calls.find(c => c.path === '/v1/responses');
  assert.ok(nativeRequest.data.tools.some(t => t.type === 'web_search'), '默认启用原生搜索');
  assert.ok(saved.conversations.every(c => c.titleState === 'done'), '完成的标题应在重启后恢复');
  assert.equal(saved.conversations.find(c => c.branches.length > 1).branches.length, 5);
  const geminiRequest = calls.find(c => c.path.startsWith('/v1beta/models/') && c.data.tools);
  assert.equal(geminiRequest.data.generationConfig.thinkingConfig.thinkingLevel, 'HIGH');
  assert.ok(geminiRequest.data.tools.some(t => t.googleSearch));
  assert.ok(geminiRequest.data.contents.some(c => c.parts.some(p => p.inlineData)));
  assert.ok(saved.settings.promptPresets.some(p => p.name === '测试研究助手' && p.content === '角色库更新后的提示词。'), '编辑后的角色库应在重启后恢复');
  assert.ok(!saved.settings.promptPresets.some(p => p.name === '临时角色'));
  const geminiCalls = calls.filter(c => c.path.startsWith('/v1beta/models/'));
  assert.ok(geminiCalls.some(c => c.data.systemInstruction.parts[0].text.includes('生成简短标题')), 'Gemini 应支持自动标题');
  const geminiCompression = geminiCalls.find(c => c.data.systemInstruction?.parts?.[0]?.text.includes('如果内容涉及创意写作'));
  assert.ok(geminiCompression, 'Gemini 应使用完整的创意写作压缩提示词');
  assert.equal(geminiCompression.data.generationConfig.maxOutputTokens, 50_000);
  assert.ok(geminiCalls.some(c => c.data.contents.some(m => m.role === 'model' && m.parts.some(p => p.thoughtSignature === 'fixture-signature'))), 'Gemini 多轮请求应保留思考签名');
  const branched = saved.conversations.find(c => c.branches.length > 1);
  assert.equal(branched.branches[0].config.system, '当前分支定制提示词。');
  console.log('stage: attachment viewer');
  const imageData = `data:image/png;base64,${(await page.screenshot({ type: 'png' })).toString('base64')}`;
  await page.evaluate(async imageData => {
    const state = await window.seekie.load(), conversation = state.conversations.find(c => c.id === state.selectedId), branch = conversation.branches.find(b => b.id === conversation.activeBranchId);
    const message = { id: crypto.randomUUID(), parentId: branch.leafId, role: 'user', text: '查看附件预览', reasoning: '', attachments: [
      { id: crypto.randomUUID(), name: 'preview.png', mime: 'image/png', size: 1, data: imageData },
      { id: crypto.randomUUID(), name: 'notes.txt', mime: 'text/plain', size: 1, data: 'data:text/plain;base64,', markdown: '# 附件预览内容\n\n' + '这是附件正文。\n\n'.repeat(30) + '### 深层标题\n\n已在应用内打开。' },
      { id: crypto.randomUUID(), name: 'plain.txt', mime: 'text/plain', size: 1, data: 'data:text/plain;base64,', markdown: '这份文档没有标题。\n\n正文应占满查看区域。' },
      { id: crypto.randomUUID(), name: 'clip.mp4', mime: 'video/mp4', size: 1, data: 'data:video/mp4;base64,' }
    ], tools: [], sources: [
      { url: 'https://example.com/one', title: '第一条来源' },
      { url: 'https://example.com/two', title: '第二条来源' },
      { url: 'https://example.com/three', title: '第三条来源' }
    ], status: 'complete', created: Date.now() };
    conversation.messages.push(message); branch.leafId = message.id;
    await window.seekie.save(state); window.dispatchEvent(new Event('seekie-reload'));
  }, imageData);
  const imageTrigger = page.getByRole('button', { name: '查看图片：preview.png' }); await imageTrigger.waitFor();
  // 来源默认收成一行，点一下才展开：一次搜索能带回十几条，全部铺开会把回答区撑得很长。
  const sourcesBox = page.locator('.message').last().locator('.sources');
  const lastSourcesOpen = want => page.waitForFunction(wanted => { const list = document.querySelectorAll('.sources'); return list[list.length - 1]?.hasAttribute('open') === wanted; }, want);
  assert.equal(await sourcesBox.locator('summary').count(), 1, '来源应是一个可展开的折叠块');
  assert.equal(await sourcesBox.evaluate(el => el.hasAttribute('open')), false, '来源默认收起');
  assert.equal(await sourcesBox.locator('.sources-list button').count(), 3, '展开后应有三条来源');
  const collapsedHeight = await sourcesBox.evaluate(el => el.getBoundingClientRect().height);
  await sourcesBox.locator('summary').click();
  await lastSourcesOpen(true);
  const expandedHeight = await sourcesBox.evaluate(el => el.getBoundingClientRect().height);
  assert.ok(expandedHeight > collapsedHeight, `展开后应更高：${collapsedHeight} -> ${expandedHeight}`);
  await sourcesBox.locator('summary').click();
  await lastSourcesOpen(false);
  await imageTrigger.click();
  const imageDialog = page.getByRole('dialog', { name: '查看附件：preview.png' }); await imageDialog.waitFor();
  assert.equal(await imageDialog.locator('.attachment-viewer-zoom span').innerText(), '100%');
  await imageDialog.getByRole('button', { name: '向左旋转' }).click();
  assert.match(await imageDialog.locator('.attachment-viewer-image').getAttribute('style'), /rotate\(270deg\)/);
  await imageDialog.getByRole('button', { name: '向右旋转' }).click();
  await imageDialog.getByRole('button', { name: '水平翻转' }).click();
  assert.match(await imageDialog.locator('.attachment-viewer-image').getAttribute('style'), /scale\(-1, 1\)/);
  await imageDialog.getByRole('button', { name: '垂直翻转' }).click();
  assert.match(await imageDialog.locator('.attachment-viewer-image').getAttribute('style'), /scale\(-1, -1\)/);
  await imageDialog.getByRole('button', { name: '水平翻转' }).click(); await imageDialog.getByRole('button', { name: '垂直翻转' }).click();
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write: async items => { window.__clipboardImageTypes = items[0].types; } } });
    window.__savedImageName = '';
    HTMLAnchorElement.prototype.click = function() { window.__savedImageName = this.download; };
  });
  await imageDialog.getByRole('button', { name: '复制图片' }).click();
  await waitFor(page, () => window.__clipboardImageTypes?.includes('image/webp'));
  await imageDialog.getByRole('button', { name: '保存图片' }).click();
  await waitFor(page, () => window.__savedImageName === 'preview.webp');
  const viewport = imageDialog.locator('.image-viewer-content'); await viewport.hover(); await page.mouse.wheel(0, -300);
  await page.waitForFunction(() => Number(document.querySelector('.attachment-viewer-zoom span')?.textContent?.replace('%', '')) > 100);
  const viewportBounds = await viewport.boundingBox();
  const beforeDrag = await imageDialog.locator('.attachment-viewer-image').getAttribute('style');
  await page.mouse.move(viewportBounds.x + viewportBounds.width / 2, viewportBounds.y + viewportBounds.height / 2); await page.mouse.down();
  await page.mouse.move(viewportBounds.x + viewportBounds.width / 2 + 40, viewportBounds.y + viewportBounds.height / 2 + 30); await page.mouse.up();
  const afterDrag = await imageDialog.locator('.attachment-viewer-image').getAttribute('style');
  assert.notEqual(afterDrag, beforeDrag, '放大后可拖动图片');
  await page.keyboard.press('Escape'); await imageDialog.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '查看附件：notes.txt' }).click();
  const fileDialog = page.getByRole('dialog', { name: '查看附件：notes.txt' }); await fileDialog.waitFor();
  await fileDialog.getByRole('heading', { name: '附件预览内容' }).waitFor();
  const markdownOutline = fileDialog.locator('.attachment-viewer-outline');
  const markdownLayout = await fileDialog.evaluate(el => ({ contentLeft: el.querySelector('.attachment-viewer-markdown').getBoundingClientRect().left, outlineRight: el.querySelector('.attachment-viewer-outline').getBoundingClientRect().right }));
  assert.ok(markdownLayout.outlineRight <= markdownLayout.contentLeft + 1, 'Markdown 大纲应位于内容左侧');
  assert.deepEqual(await markdownOutline.locator('button').allTextContents(), ['附件预览内容', '深层标题']);
  await markdownOutline.getByRole('button', { name: '深层标题' }).click();
  assert.equal(await markdownOutline.getByRole('button', { name: '深层标题' }).getAttribute('class'), 'active');
  await fileDialog.getByRole('button', { name: '关闭附件预览' }).click(); await fileDialog.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '查看附件：plain.txt' }).click();
  const plainDialog = page.getByRole('dialog', { name: '查看附件：plain.txt' }); await plainDialog.waitFor();
  const plainLayout = await plainDialog.evaluate(el => ({ layout: el.querySelector('.attachment-viewer-markdown-layout').getBoundingClientRect(), content: el.querySelector('.attachment-viewer-markdown').getBoundingClientRect(), outlineCount: el.querySelectorAll('.attachment-viewer-outline').length }));
  assert.equal(plainLayout.outlineCount, 0, '无标题的 Markdown 文档应隐藏大纲');
  assert.equal(plainLayout.content.left, plainLayout.layout.left, '无标题时正文应从查看区域左侧开始');
  assert.equal(plainLayout.content.width, plainLayout.layout.width, '无标题时正文应占满查看区域');
  await plainDialog.getByRole('button', { name: '关闭附件预览' }).click(); await plainDialog.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '查看附件：clip.mp4' }).click();
  const videoDialog = page.getByRole('dialog', { name: '查看附件：clip.mp4' }); await videoDialog.waitFor();
  const videoSizing = await videoDialog.locator('video').evaluate(video => ({ objectFit: getComputedStyle(video).objectFit, width: video.getBoundingClientRect().width, height: video.getBoundingClientRect().height, parentWidth: video.parentElement.getBoundingClientRect().width, parentHeight: video.parentElement.getBoundingClientRect().height }));
  assert.equal(videoSizing.objectFit, 'contain'); assert.equal(videoSizing.width, videoSizing.parentWidth); assert.equal(videoSizing.height, videoSizing.parentHeight);
  await videoDialog.getByRole('button', { name: '关闭附件预览' }).click(); await videoDialog.waitFor({ state: 'hidden' });
  const versionFixture = await page.evaluate(async () => {
    const state = await window.seekie.load(), conversation = state.conversations.find(c => c.id === state.selectedId), parentBranch = conversation.branches.find(b => b.id === conversation.activeBranchId);
    const user = { id: crypto.randomUUID(), parentId: parentBranch.leafId, role: 'user', text: '切换失败回答版本', reasoning: '', attachments: [], tools: [], sources: [], status: 'complete', created: Date.now() };
    const failed = { id: crypto.randomUUID(), parentId: user.id, role: 'assistant', text: '', reasoning: '', attachments: [], tools: [], sources: [], status: 'error', error: '模拟生成失败', modelId: parentBranch.config.modelId, created: Date.now() };
    const toolId = crypto.randomUUID();
    const complete = { id: crypto.randomUUID(), parentId: user.id, role: 'assistant', text: '第一段正文。最后一段正文。', reasoning: '第一次思考。第二次思考。', attachments: [], tools: [{ id: toolId, name: 'web_fetch', input: '{"url":"https://example.com/one"}', output: '读取完成', status: 'done', started: Date.now(), elapsed: 120 }], sources: [], status: 'complete', modelId: parentBranch.config.modelId, segments: [{ type: 'text', text: '第一段正文。' }, { type: 'reasoning', text: '第一次思考。' }, { type: 'tool', toolId }, { type: 'text', text: '最后一段正文。' }, { type: 'reasoning', text: '第二次思考。' }], created: Date.now() };
    conversation.messages.push(user, failed, complete);
    const makeBranch = (message, name) => ({ ...structuredClone(parentBranch), id: crypto.randomUUID(), name, parentBranchId: parentBranch.id, originId: message.id, leafId: message.id, summary: undefined, draft: '', draftAttachments: [], scrollTop: 0, updated: Date.now() });
    const failedBranch = makeBranch(failed, '失败回答分支'), completeBranch = makeBranch(complete, '成功回答分支');
    conversation.branches.push(failedBranch, completeBranch); conversation.activeBranchId = completeBranch.id;
    await window.seekie.save(state); window.dispatchEvent(new Event('seekie-reload'));
    return { conversationId: conversation.id, userId: user.id, failedId: failed.id, completeId: complete.id, failedBranchId: failedBranch.id, completeBranchId: completeBranch.id };
  });
  const completeVersion = page.locator(`.message.assistant[data-id="${versionFixture.completeId}"]`); await completeVersion.waitFor();
  assert.deepEqual(await completeVersion.locator('.message-content, .thinking, .tool-card').evaluateAll(elements => elements.map(element => element.classList.contains('message-content') ? 'text' : element.classList.contains('thinking') ? 'reasoning' : 'tool')), ['text', 'reasoning', 'tool', 'text', 'reasoning']);
  const previousVersion = completeVersion.getByTitle('上一个版本'); assert.equal(await previousVersion.isDisabled(), false);
  await previousVersion.click();
  await waitFor(page, async ({ conversationId, branchId }) => { const state = await window.seekie.load(); return state.conversations.find(c => c.id === conversationId).activeBranchId === branchId; }, { conversationId: versionFixture.conversationId, branchId: versionFixture.failedBranchId });
  const failedVersion = page.locator(`.message.assistant[data-id="${versionFixture.failedId}"]`); await failedVersion.waitFor();
  assert.equal(await failedVersion.getByTitle('下一个版本').isDisabled(), false, '失败回答之后仍可切换到下一个版本');
  await failedVersion.getByTitle('下一个版本').click();
  await waitFor(page, async ({ conversationId, branchId }) => { const state = await window.seekie.load(); return state.conversations.find(c => c.id === conversationId).activeBranchId === branchId; }, { conversationId: versionFixture.conversationId, branchId: versionFixture.completeBranchId });
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.__copiedAnswer = text; } } }));
  // The answer has two body blocks (a tool call and reasoning sit between them); copying takes both.
  await completeVersion.getByTitle('复制正文').click(); await waitFor(page, () => (window.__copiedAnswer || '').replace(/\s+/g, '') === '第一段正文。最后一段正文。');
  // Copy flavours: Markdown stays the toolbar behaviour, plain text drops the markers, rich text
  // also fills text/html. The stub only exposes writeText, so the plain fallback is observable.
  await completeVersion.getByTitle('复制正文').click({ button: 'right' });
  const copyMenu = page.locator('.message-context-menu'); await copyMenu.waitFor();
  const copyItems = await copyMenu.innerText();
  assert.match(copyItems, /复制正文（Markdown）/); assert.match(copyItems, /复制正文（纯文本）/); assert.match(copyItems, /复制正文（富文本）/);
  assert.doesNotMatch(copyItems, /复制选中/, '未选中文字时不应出现选区复制');
  await copyMenu.getByRole('menuitem', { name: '复制正文（纯文本）' }).click();
  await waitFor(page, () => (window.__copiedAnswer || '').replace(/\s+/g, '') === '第一段正文。最后一段正文。');
  // With a selection the menu offers the selection first, in both flavours.
  await completeVersion.locator('.message-content').first().evaluate(node => {
    const range = document.createRange(); range.selectNodeContents(node);
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
  });
  await completeVersion.getByTitle('复制正文').click({ button: 'right' });
  const selectionMenu = page.locator('.message-context-menu'); await selectionMenu.waitFor();
  assert.match(await selectionMenu.innerText(), /复制选中（纯文本）/);
  await page.screenshot({ path: join(directory, 'copy-menu-selection.png') });
  await selectionMenu.getByRole('menuitem', { name: '复制选中（纯文本）' }).click();
  await waitFor(page, () => (window.__copiedAnswer || '').includes('正文'));
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  await completeVersion.getByTitle('编辑为新版本').click();
  const answerEditor = page.locator('.edit-box textarea');
  await page.locator('.edit-box .edit-bodies').waitFor();
  assert.deepEqual(await answerEditor.evaluateAll(nodes => nodes.map(node => node.value)), ['第一段正文。', '最后一段正文。'], '编辑应载入每一个正文段');
  assert.deepEqual(await answerEditor.evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))), ['第 1 段正文', '第 2 段正文']);
  await page.screenshot({ path: join(directory, 'answer-editor.png') });
  const editorArea = page.locator('.edit-box .edit-bodies');
  const editLayout = await page.evaluate(() => {
    const scroller = document.querySelector('.message-scroll'), edit = document.querySelector('.edit-box'), actions = edit?.querySelector('.button-row');
    if (!scroller || !edit || !actions) throw new Error('编辑控件布局缺失');
    const scrollRect = scroller.getBoundingClientRect(), editRect = edit.getBoundingClientRect(), actionsRect = actions.getBoundingClientRect();
    const network = document.querySelector('.search-toggle'), options = document.querySelector('.composer-option');
    const networkRect = network.getBoundingClientRect(), optionsRect = options.getBoundingClientRect();
    const networkText = network.querySelector('span')?.getBoundingClientRect() || networkRect, optionsText = options.querySelector('svg').getBoundingClientRect();
    return { editorTop: editRect.top - scrollRect.top, actionsBottom: actionsRect.bottom, scrollBottom: scrollRect.bottom, networkHeight: networkRect.height, optionsHeight: optionsRect.height, networkTextSize: networkText.width, optionsIconSize: optionsText.width };
  });
  assert.ok(editLayout.editorTop >= 0 && editLayout.editorTop <= 20, '编辑框打开后应滚到视口顶部附近');
  assert.ok(editLayout.actionsBottom <= editLayout.scrollBottom, '取消和保存按钮应留在可视区域内');
  assert.ok(Math.abs(editLayout.networkHeight - editLayout.optionsHeight) < 1, '联网按钮与会话选项按钮应等高');
  assert.ok(editLayout.networkTextSize > 0, '联网开关是文字标签，应有文字宽度');
  // The hint and the buttons share a row; shrinking the window to its minimum must not overlap them.
  const previousSize = await desktop.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; const size = window.getSize(); window.setSize(800, size[1]); return size; });
  await page.waitForTimeout(200);
  const footerLayout = await page.evaluate(() => {
    const footer = document.querySelector('.edit-box .edit-footer');
    const hint = footer?.querySelector('small'), actions = footer?.querySelector('.button-row');
    if (!footer || !hint || !actions) throw new Error('编辑区的提示或按钮缺失');
    const hintRect = hint.getBoundingClientRect(), actionsRect = actions.getBoundingClientRect();
    return { windowWidth: innerWidth, sameLine: Math.abs(hintRect.top - actionsRect.top) < 12, hintRight: hintRect.right, hintBottom: hintRect.bottom, actionsLeft: actionsRect.left, actionsTop: actionsRect.top };
  });
  assert.ok(footerLayout.windowWidth <= 820, `窗口应已收窄到最小宽度，实际 ${footerLayout.windowWidth}`);
  assert.ok(footerLayout.sameLine ? footerLayout.hintRight <= footerLayout.actionsLeft + 1 : footerLayout.hintBottom <= footerLayout.actionsTop + 1, `提示与按钮不得重叠：${JSON.stringify(footerLayout)}`);
  await desktop.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(size[0], size[1]), previousSize);
  await page.waitForTimeout(200);
  const editorHeight = (await editorArea.boundingBox()).height;
  assert.ok(editorHeight >= 300, '回答编辑框仍应有足够高度');
  assert.ok(editorHeight <= (await page.evaluate(() => innerHeight)) - 300, '回答编辑框应保持在视口可用高度内');
  await answerEditor.last().fill('改写后的最后正文。'); await page.getByRole('button', { name: '保存新版本' }).click();
  const editedSegments = await page.evaluate(async ({ conversationId, userId }) => {
    const conversation = (await window.seekie.load()).conversations.find(c => c.id === conversationId);
    const edited = conversation.messages.find(message => message.edited && message.parentId === userId);
    return { text: edited.text, segments: edited.segments, toolCount: edited.tools.length };
  }, versionFixture);
  assert.equal(editedSegments.text, '第一段正文。\n\n改写后的最后正文。', '编辑后每段正文仍然分开保存');
  assert.deepEqual(editedSegments.segments.map(segment => segment.type === 'tool' ? 'tool' : `${segment.type}:${segment.text}`), ['text:第一段正文。', 'reasoning:第一次思考。', 'tool', 'text:改写后的最后正文。', 'reasoning:第二次思考。']);
  assert.equal(editedSegments.toolCount, 1);

  const thinkingFixture = await page.evaluate(async () => {
    const state = await window.seekie.load(), conversation = state.conversations.find(c => c.id === state.selectedId), branch = conversation.branches.find(b => b.id === conversation.activeBranchId);
    const user = { id: crypto.randomUUID(), parentId: branch.leafId, role: 'user', text: '检查思考摘要自动收起', reasoning: '', attachments: [], tools: [], sources: [], status: 'complete', created: Date.now() };
    const answer = { id: crypto.randomUUID(), parentId: user.id, role: 'assistant', text: '', reasoning: '正在生成的思考摘要。', attachments: [], tools: [], sources: [], status: 'streaming', modelId: branch.config.modelId, created: Date.now() };
    conversation.messages.push(user, answer); branch.leafId = answer.id;
    await window.seekie.save(state); window.dispatchEvent(new Event('seekie-reload'));
    return { conversationId: conversation.id, answerId: answer.id };
  });
  const thinking = page.locator(`.message.assistant[data-id="${thinkingFixture.answerId}"] .thinking`); await thinking.waitFor();
  await waitFor(page, async id => document.querySelector(`.message.assistant[data-id="${id}"] .thinking`)?.open === true, thinkingFixture.answerId);
  await page.evaluate(async ({ conversationId, answerId }) => {
    const state = await window.seekie.load(), conversation = state.conversations.find(c => c.id === conversationId), answer = conversation.messages.find(m => m.id === answerId);
    answer.status = 'complete'; answer.text = '思考摘要结束后的回答。'; await window.seekie.save(state); window.dispatchEvent(new Event('seekie-reload'));
  }, thinkingFixture);
  await waitFor(page, async id => document.querySelector(`.message.assistant[data-id="${id}"] .thinking`)?.open === false, thinkingFixture.answerId);
  await thinking.locator('summary').click(); assert.equal(await thinking.evaluate(el => el.open), true, '回答完成后仍可手动展开思考摘要');
  console.log('stage: whale lady');
  // 新对话页的鲸鱼娘入口：一键换角色，并替用户把开场白填进输入框。
  // 这里不能复用前面那个 input 定位器——它绑在上一次启动的窗口上，重启后已经失效。
  await page.getByRole('button', { name: /新建对话/ }).first().click();
  await page.locator('.starter-grid').waitFor();
  assert.equal(await page.locator('.welcome .text-link').count(), 1, '新对话页应提供鲸鱼娘入口');
  await page.locator('.welcome .text-link').click();
  // 输入框由组件本地状态驱动，填充要等一次 React 渲染，所以等它出现而不是立刻断言。
  await waitFor(page, () => document.querySelector('textarea[aria-label="消息输入"]').value === '鲸鱼娘，来和我说说话吧。');
  assert.equal(await page.locator('.header-title .role-preset').innerText(), '鲸鱼娘', '顶栏应显示当前角色是鲸鱼娘');
  await page.screenshot({ path: join(directory, 'whale-lady.png') });
  console.log('stage: sidebar time groups');
  // 侧栏按作息日分组（凌晨 6 点换日）：准备跨分组的会话，验证顺序、搜索分组与吸顶。
  const groupingSnapshot = await page.evaluate(async () => JSON.stringify(await window.seekie.load()));
  const groupingOriginalCount = await page.evaluate(async () => (await window.seekie.load()).conversations.length);
  await page.evaluate(async () => {
    const state = await window.seekie.load();
    const template = state.conversations.find(conversation => conversation.messages.length) || state.conversations[0];
    // 用"作息日中午"构造时间：脚本在凌晨跑时也不会因为 now-24h 落进别的分组。
    const scheduledNoon = daysAgo => {
      const shifted = new Date(Date.now() - 6 * 3600e3);
      shifted.setDate(shifted.getDate() - daysAgo); shifted.setHours(12, 0, 0, 0);
      return shifted.getTime() + 6 * 3600e3;
    };
    // 20 条足够让列表溢出，吸顶断言才有意义。
    const offsets = [0, 1, 1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20, 25, 29, 35, 40, 50, 60];
    const extra = offsets.map((days, index) => {
      const updated = scheduledNoon(days);
      const branch = { ...structuredClone(template.branches[0]), id: crypto.randomUUID(), name: '主线', parentBranchId: null, originId: null, leafId: null, summary: undefined, updated };
      return { ...structuredClone(template), id: crypto.randomUUID(), title: `分组检查 ${index}`, manualTitle: true, titleState: 'done', archived: false, created: updated, updated, activeBranchId: branch.id, branches: [branch], messages: [], backgroundUsage: [] };
    });
    // 保留原会话：它们引用的附件文件不能被这次保存当成孤儿删掉，否则恢复快照会失败。
    state.conversations.forEach((conversation, index) => { conversation.updated = scheduledNoon(offsets[index % offsets.length]); });
    state.conversations.push(...extra);
    state.selectedId = extra[0].id;
    await window.seekie.save(state); window.dispatchEvent(new Event('seekie-reload'));
  });
  await waitFor(page, async count => (await window.seekie.load()).conversations.length === count, groupingOriginalCount + 20);
  await page.locator('.conversation-group').first().waitFor();
  // 侧栏是虚拟列表：只有视口内的行在 DOM 里，所以「有几条会话」只能靠滚动收集，不能数节点。
  const groupingCollect = async () => {
    const titles = new Set();
    // 按 id 收集：会话标题可能重名，按标题去重会少算。
    const collect = async () => { for (const id of await page.locator('.conversation-item').evaluateAll(nodes => nodes.map(node => node.dataset.id))) if (id) titles.add(id); };
    await page.evaluate(() => { document.querySelector('.conversation-list').scrollTop = 0; });
    await page.waitForTimeout(60);
    for (let guard = 0; guard < 40; guard++) {
      await collect();
      const done = await page.evaluate(() => { const list = document.querySelector('.conversation-list'); return list.scrollTop + list.clientHeight >= list.scrollHeight - 2; });
      if (done) break;
      await page.evaluate(() => { const list = document.querySelector('.conversation-list'); list.scrollTop += Math.max(120, list.clientHeight - 80); });
      await page.waitForTimeout(40);
    }
    return { titles, headers: await page.locator('.conversation-group').allInnerTexts() };
  };
  const groupingAll = await groupingCollect();
  await page.evaluate(() => { document.querySelector('.conversation-list').scrollTop = 0; });
  await page.waitForTimeout(120);
  // 只看真实分组行：吸顶覆盖层也带 .conversation-group，不能算进顺序里。
  const groupingTop = await page.locator('.conversation-rows .conversation-group').allInnerTexts();
  assert.deepEqual(groupingTop.slice(0, 4), ['今天', '昨天', '过去 7 天', '过去 30 天'], `分组顺序不对：${groupingTop}`);
  assert.match(groupingAll.headers.at(-1), /^(\d+月|\d{4}年)$/, `更早的会话应按月或年分组，实际：${groupingAll.headers.at(-1)}`);
  assert.equal(groupingAll.titles.size, groupingOriginalCount + 20, '分组不应丢失或重复会话');
  // 搜索时同样保留分组。
  const groupingSearch = page.getByRole('textbox', { name: '搜索对话' });
  await groupingSearch.fill('分组检查');
  await page.waitForTimeout(150);
  assert.equal((await groupingCollect()).titles.size, 20, '搜索结果条数不对');
  assert.ok(await page.locator('.conversation-group').count() >= 2, '搜索结果仍应按时间分组');
  await groupingSearch.fill('');
  await page.waitForTimeout(100);
  await page.evaluate(() => { document.querySelector('.conversation-list').scrollTop = 150; });
  await page.waitForTimeout(120);
  const groupingPinned = await page.evaluate(() => {
    const list = document.querySelector('.conversation-list');
    const pinned = document.querySelector('.conversation-pinned');
    if (!pinned) return null;
    return { position: getComputedStyle(pinned).position, offset: Math.round(pinned.getBoundingClientRect().top - list.getBoundingClientRect().top), label: pinned.textContent };
  });
  assert.equal(groupingPinned?.position, 'sticky', '吸顶标题应固定在列表顶部');
  assert.ok(Math.abs(groupingPinned.offset) <= 1, `滚动后应有标题吸顶，实际偏移：${groupingPinned.offset}`);
  assert.ok(groupingPinned.label, '吸顶标题不应为空');
  await page.screenshot({ path: join(directory, 'sidebar-groups.png') });
  // 复原状态，收尾断言仍看到原来的会话。
  await page.evaluate(async text => { await window.seekie.save(JSON.parse(text)); window.dispatchEvent(new Event('seekie-reload')); }, groupingSnapshot);
  await waitFor(page, async count => (await window.seekie.load()).conversations.length === count, groupingOriginalCount);
  console.log('stage: composer context menu');
  // 输入框右键：编辑动作与应用动作共用一套菜单，且要替换浏览器原生菜单。
  const composerMenuInput = page.getByRole('textbox', { name: '消息输入' });
  await composerMenuInput.waitFor();
  await composerMenuInput.fill('右键菜单检查');
  await composerMenuInput.click();
  await page.keyboard.press('ControlOrMeta+A');
  await composerMenuInput.click({ button: 'right' });
  await page.locator('.composer-context-menu').waitFor();
  assert.deepEqual(await page.locator('.composer-context-menu').getByRole('menuitem').allInnerTexts(),
    ['剪切', '复制', '粘贴', '全选', '清空草稿', '添加图片或附件', '发送', '会话选项'], '右键菜单项应完整');
  await page.screenshot({ path: join(directory, 'composer-context-menu.png') });
  await page.locator('.composer-context-menu').getByRole('menuitem', { name: '复制' }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), '右键菜单检查', '复制应写入剪贴板');
  assert.equal(await page.locator('.composer-context-menu').count(), 0, '点完菜单项应收起菜单');
  await composerMenuInput.click({ button: 'right' });
  await page.locator('.composer-context-menu').getByRole('menuitem', { name: '全选' }).click();
  assert.deepEqual(await composerMenuInput.evaluate(el => [el.selectionStart, el.selectionEnd, el.value.length]), [0, 6, 6], '全选应覆盖整段草稿');
  await composerMenuInput.click({ button: 'right' });
  await page.locator('.composer-context-menu').getByRole('menuitem', { name: '剪切' }).click();
  await waitFor(page, () => document.querySelector('textarea[aria-label="消息输入"]').value === '');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), '右键菜单检查', '剪切应把选中内容放进剪贴板');
  await composerMenuInput.click({ button: 'right' });
  await page.locator('.composer-context-menu').getByRole('menuitem', { name: '粘贴' }).click();
  await waitFor(page, () => document.querySelector('textarea[aria-label="消息输入"]').value === '右键菜单检查');
  await composerMenuInput.click({ button: 'right' });
  await page.locator('.composer-context-menu').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.composer-context-menu').waitFor({ state: 'hidden' });
  await composerMenuInput.click({ button: 'right' });
  await page.locator('.composer-context-menu').getByRole('menuitem', { name: '清空草稿' }).click();
  await waitFor(page, () => document.querySelector('textarea[aria-label="消息输入"]').value === '');
  await composerMenuInput.click({ button: 'right' });
  await page.locator('.composer-context-menu').getByRole('menuitem', { name: '会话选项' }).click();
  await page.locator('.config-popover').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.config-popover').waitFor({ state: 'hidden' });
  console.log('stage: validation complete');
  console.log(`PASS: Electron desktop, 4 protocols including native Gemini, prompt preset library, auto title, branch isolation and failed-version switching, regeneration, manual edits, compression, aligned compact title rows, inline connection and role fields, image rotate/flip/copy/save/zoom/pan, Markdown outline and fitted video preview, ordered body/thinking/tool events, last-body copy/edit, tall answer editor, conversation search and Ctrl+F/Ctrl+I, time-grouped sidebar with sticky headers, composer right-click menu with editing actions, icon-state networking toggle, tool-adjusted generation speed, resizable composer, bottom toolbar, reasoning levels and auto-collapse, default search, local credentials, answer dates, hover/click usage metrics, restart recovery, window layout restore (size, maximized, outline) and sidebar multi select with batch archive/delete, select all, blank-area context menu and undoable delete. Screenshot: ${join(directory,'desktop.png')}`);
} finally {
  if (desktop) { await desktop.evaluate(({ app }) => app.exit(0)).catch(() => {}); await desktop.close().catch(() => {}); } server.close(); if (vite) await vite.close();
  // Keep the temporary fixture and screenshot for inspection, never mix with user data.
}
