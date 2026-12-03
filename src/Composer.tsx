import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, BookOpen, Check, ChevronDown, ClipboardPaste, Copy, Eraser, ImagePlus, Paperclip, Plus, Scissors, Settings as SettingsIcon, Square, TextSelect, X } from 'lucide-react';
import { useAttachmentPayload } from './attachment_cache';
import { defaultModelEffort, EFFORT_OFF, estimateTokens, outputBudget, SEARCH_MODE_LABELS, WEB_FETCH_LABELS, WHALELADY_SYSTEM_PROMPT } from './domain';
import ModelPicker from './ModelPicker';
import type { Attachment, Branch, Connection, Conversation, Model, PromptPreset } from './types';

// A draft image may still be in flight from the main process when a saved draft is restored.
function DraftImage({ attachment }: { attachment: Attachment }) {
  const payload = useAttachmentPayload(attachment);
  return <img src={payload} alt={attachment.name} title={attachment.name}/>;
}
// The input area of the chat: draft text and attachments, the model and effort selectors, the
// session options popover, the networking toggle, the send/stop button and its own height handle.
export default function Composer({ branch, model, models, connections, busy, pending, height, draftReset, textareaRef,
  networkingEnabled, networkUnavailable, effectiveSearch, webFetchMode, samplingSupported, samplingHelp, ollamaSearchConfigured,
  hasExaKey, deepseekSearchConfigured, promptPresets, backgroundUsage, userTurnCount, favoriteModels, recentModels, defaultSearch, contextTokens, convertingAttachments,
  onHeightChange, onDraftChange, onRemoveAttachment, onAttach, onSend, onStop, onCompress, onUpdateConfig, onToggleFavorite, onNewChat, onNotice
}: {
  branch: Branch | null; model?: Model; models: Model[]; connections: Connection[]; busy: boolean; pending: boolean;
  height: number; draftReset: number; textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  networkingEnabled: boolean; networkUnavailable: boolean; effectiveSearch: string; webFetchMode: string; samplingSupported: boolean; samplingHelp: string; ollamaSearchConfigured: boolean;
  hasExaKey: boolean; deepseekSearchConfigured: boolean; promptPresets: PromptPreset[]; backgroundUsage?: Conversation['backgroundUsage']; userTurnCount: number;
  favoriteModels: string[]; recentModels: string[]; defaultSearch: Branch['config']['search'];
  // 历史部分由 App 算好并缓存；输入框这边只加「草稿文字 + 待发附件」这一小段。
  contextTokens: number; convertingAttachments: string[];
  onHeightChange: (height: number) => void; onDraftChange: (text: string) => void; onRemoveAttachment: (attachment: Attachment) => void; onAttach: (files: File[]) => void;
  onSend: () => void; onStop: () => void; onCompress: () => void; onUpdateConfig: (values: Partial<Branch['config']>) => void; onToggleFavorite: (modelId: string) => void;
  onNewChat: () => void; onNotice: (message: string) => void;
}) {
  const composerDrag = useRef<{ y: number; height: number } | null>(null);
  const composing = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null), optionsPopoverRef = useRef<HTMLDivElement>(null), inputMenuRef = useRef<HTMLDivElement>(null);
  const [options, setOptions] = useState(false);
  const [inputMenu, setInputMenu] = useState<{ x: number; y: number } | null>(null);
  // 输入内容由本地状态驱动：App 不再为每次按键克隆整份状态并重渲染，所以 value 不能直接绑
  // branch.draft（它在保存前是滞后的）。branch.draft 变化时同步过来——发消息后清空、切换分支、
  // 程序化填充（点建议、加附件）都靠这一步。
  const [text, setText] = useState(branch?.draft || '');
  // draftReset：App 自己清空草稿时（发送之后）递增。只看 branch.draft 的变化是不够的——
  // 打字时草稿只进本地缓存、不进 state，branch.draft 一直是空串，发送时把它设成空串
  // 也就「没有变化」，输入框会一直留着刚发出去的那段话。
  useEffect(() => { setText(branch?.draft || ''); }, [branch?.id, branch?.draft, draftReset]);
  // 上下文预算＝历史（App 算好）+ 输入框文字 + 待发附件。三者分开缓存：打字时只重算文字那一点
  // （0.03ms），附件那部分只在附件增删或 Markdown 回来时才走一遍——它有 1MB 上限，不能每次按键都数。
  const draftAttachments = branch?.draftAttachments || [];
  const draftMessage = { id: 'draft', parentId: null, role: 'user' as const, text: '', reasoning: '', attachments: [] as Attachment[], tools: [], sources: [], status: 'complete' as const, created: 0 };
  const textTokens = useMemo(() => estimateTokens([{ ...draftMessage, text }]), [text]);
  const attachmentKey = draftAttachments.map(a => `${a.id}:${a.markdown?.length ?? 0}`).join(',');
  const attachmentTokens = useMemo(() => estimateTokens([{ ...draftMessage, attachments: draftAttachments }]), [attachmentKey]);
  const windowSize = model?.contextWindow || 0;
  const totalTokens = contextTokens + textTokens + attachmentTokens;
  const overWindow = windowSize > 0 && totalTokens > windowSize;
  const outputRoom = windowSize > 0 ? outputBudget(windowSize, totalTokens, model?.maxOutput || 0).maxOutput : 0;
  const converting = convertingAttachments.length > 0;
  // 迟滞：60% 出现、55% 才消失。否则在边界上打字会让它反复出现/消失，整行跟着抖。
  const [tokenShown, setTokenShown] = useState(false);
  useEffect(() => {
    if (!windowSize) { setTokenShown(false); return; }
    const ratio = totalTokens / windowSize;
    setTokenShown(shown => (ratio >= 0.6 ? true : ratio < 0.55 ? false : shown));
  }, [totalTokens, windowSize]);
  const shortTokens = (value: number) => value >= 10_000 ? `${Math.round(value / 1000)}K` : String(value);
  const tokenBadge = (tokenShown || converting) && windowSize ? <span
    className={`token-badge ${overWindow ? 'danger' : totalTokens / windowSize >= 0.75 ? 'warning' : ''}`}
    title={overWindow
      ? `这条消息加上历史约 ${totalTokens.toLocaleString('zh-CN')} token，超过模型窗口 ${windowSize.toLocaleString('zh-CN')}`
      : `上下文 ${totalTokens.toLocaleString('zh-CN')} / ${windowSize.toLocaleString('zh-CN')}\n历史 ${shortTokens(contextTokens)} · 附件 ${shortTokens(attachmentTokens)} · 输入框 ${shortTokens(textTokens)}${outputRoom ? `\n本次最多可输出 ${shortTokens(outputRoom)}` : '\n已经没有给回答留出空间'}`}>
    {converting ? '转换中…' : overWindow ? `超出 ${shortTokens(totalTokens - windowSize)}` : `${shortTokens(totalTokens)} · ${Math.round(totalTokens / windowSize * 100)}%`}
  </span> : null;
  // 按钮上显示当前分支用的角色名：优先按提示词内容匹配角色库；角色被删了但用的是内置的
  // 鲸鱼娘提示词时，仍认得出她。
  const roleName = (() => {
    const system = branch?.config.system || '';
    const matched = promptPresets.find(p => p.content === system);
    if (matched) return matched.name || '未命名角色';
    if (system === WHALELADY_SYSTEM_PROMPT) return '鲸鱼娘';
    return '自定义提示词';
  })();
  // The composer keeps its option popover, so it also owns closing it on Escape or outside clicks.
  useEffect(() => {
    if (!options) return;
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || optionsPopoverRef.current?.contains(target) || target.closest('.composer-option')) return;
      setOptions(false);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOptions(false); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [options]);
  // 输入框右键菜单：原生菜单与应用风格不一致，把编辑动作和常用应用动作收在同一套菜单里。
  const hasSelection = !!(textareaRef.current && textareaRef.current.selectionEnd > textareaRef.current.selectionStart);
  const closeInputMenu = () => setInputMenu(null);
  const insertDraft = (value: string, caret: number) => {
    setText(value); onDraftChange(value);
    requestAnimationFrame(() => { const el = textareaRef.current; el?.focus(); el?.setSelectionRange(caret, caret); });
  };
  const cutSelection = () => {
    const el = textareaRef.current; if (!el || el.selectionEnd <= el.selectionStart) return;
    const start = el.selectionStart, end = el.selectionEnd;
    navigator.clipboard.writeText(text.slice(start, end))
      .then(() => insertDraft(text.slice(0, start) + text.slice(end), start))
      .catch(e => onNotice(String(e)));
    closeInputMenu();
  };
  const copyDraft = () => {
    const el = textareaRef.current;
    const selected = el && el.selectionEnd > el.selectionStart ? text.slice(el.selectionStart, el.selectionEnd) : text;
    navigator.clipboard.writeText(selected).catch(e => onNotice(String(e)));
    closeInputMenu();
  };
  const pasteDraft = () => {
    navigator.clipboard.readText().then(value => {
      const el = textareaRef.current, start = el?.selectionStart ?? text.length, end = el?.selectionEnd ?? text.length;
      insertDraft(text.slice(0, start) + value + text.slice(end), start + value.length);
    }).catch(e => onNotice(String(e)));
    closeInputMenu();
  };
  const selectAll = () => {
    closeInputMenu();
    requestAnimationFrame(() => { const el = textareaRef.current; el?.focus(); el?.select(); });
  };
  useEffect(() => {
    if (!inputMenu) return;
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || !inputMenuRef.current?.contains(target)) setInputMenu(null);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setInputMenu(null); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [inputMenu]);
  return <>
    <div className="composer-area">
          {branch ? <>
            <div className="composer">
              <div className="composer-resize" role="separator" aria-label="调整输入框高度" aria-orientation="horizontal" aria-valuemin={47} aria-valuemax={Math.max(47, Math.min(420, window.innerHeight * 0.45))} aria-valuenow={height} tabIndex={0} title="上下拖动调整输入框高度，也可使用方向键" onPointerDown={e => { if (e.button !== 0) return; e.preventDefault(); e.currentTarget.focus(); composerDrag.current = { y: e.clientY, height: textareaRef.current?.getBoundingClientRect().height || height }; e.currentTarget.setPointerCapture(e.pointerId); }} onPointerMove={e => { const drag = composerDrag.current; if (drag) onHeightChange(drag.height + drag.y - e.clientY); }} onPointerUp={e => { composerDrag.current = null; if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); }} onPointerCancel={() => { composerDrag.current = null; }} onLostPointerCapture={() => { composerDrag.current = null; }} onKeyDown={e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); onHeightChange((textareaRef.current?.getBoundingClientRect().height || height) + (e.key === 'ArrowUp' ? 24 : -24)); } else if (e.key === 'Home') { e.preventDefault(); onHeightChange(47); } else if (e.key === 'End') { e.preventDefault(); onHeightChange(420); } }}>
                <span/>
              </div>
              <div className="draft-attachments">
                {branch.draftAttachments.map(a => <div key={a.id} className="draft-attachment">
                  {a.mime.startsWith('image/') ? <DraftImage attachment={a}/> : <span className="attachment-chip" title={a.name}>
                    <Paperclip size={15}/>
                    {a.name}
                    {convertingAttachments.includes(a.id) && <em className="attachment-converting">转换中</em>}
                  </span>}
                  <button className="icon-button" title="移除附件" onClick={() => onRemoveAttachment(a)}>
                    <X size={12}/>
                  </button>
                </div>)}
              </div>
              <textarea aria-label="消息输入" style={{ height: height }} ref={textareaRef} rows={2} placeholder={model ? '发送消息（Ctrl+I 聚焦，Shift+回车换行），或从回答中开启一个新分支…' : '先在设置中连接模型（Ctrl+I 聚焦输入，Shift+回车换行）…'} value={text} onChange={e => { setText(e.target.value); onDraftChange(e.target.value); }} onCompositionStart={() => composing.current = true} onCompositionEnd={() => composing.current = false} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !composing.current) { e.preventDefault(); onSend(); } }} onPaste={e => { const files = [...e.clipboardData.files]; if (files.length) { e.preventDefault(); onAttach(files); } }}
                onContextMenu={event => { event.preventDefault(); setOptions(false); setInputMenu({ x: event.clientX, y: event.clientY }); }}/>
              <div className="composer-bottom">
                <button className="icon-button" type="button" aria-label="添加图片或附件" title="添加图片或附件" onClick={() => fileRef.current?.click()}>
                  <ImagePlus size={20}/>
                </button>
                <input hidden ref={fileRef} type="file" multiple onChange={e => { onAttach([...e.target.files || []]); e.target.value = ''; }}/>
                <div className="composer-meta">
                  <div className="popover-anchor">
                    <button className="composer-option" aria-label={`会话选项：${roleName}`} title={roleName} onClick={() => setOptions(!options)}>
                      <SettingsIcon size={14}/>{roleName}<ChevronDown size={12} className="option-chevron"/>
                    </button>
                    {options && <div className="popover config-popover" ref={optionsPopoverRef}>
                      <div className="config-popover-heading">
                        <h3>当前分支设置</h3>
                        <button className="icon-button" aria-label="关闭会话选项" title="关闭会话选项" onClick={() => setOptions(false)}>
                          <X size={16}/>
                        </button>
                      </div>
                      <div className="sampling-row">
                        <label className="sampling-field">温度<input aria-label="温度" type="number" min="0" max="2" step="0.1" defaultValue={branch.config.temperature ?? 1} disabled={busy || !samplingSupported} title={samplingHelp} onBlur={e => { const raw = e.currentTarget.value.trim() ? Number(e.currentTarget.value) : 1, value = Number.isFinite(raw) ? Math.max(0, Math.min(2, raw)) : 1; e.currentTarget.value = String(value); onUpdateConfig({ temperature: value }); }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}/>
                        </label>
                        <label className="sampling-field">top_p<input aria-label="top_p" type="number" min="0" max="1" step="0.05" defaultValue={branch.config.topP ?? 1} disabled={busy || !samplingSupported} title={samplingHelp} onBlur={e => { const raw = e.currentTarget.value.trim() ? Number(e.currentTarget.value) : 1, value = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 1; e.currentTarget.value = String(value); onUpdateConfig({ topP: value }); }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}/>
                        </label>
                      </div>
                      <p className="muted sampling-note">
                        {samplingSupported ? '采样设置仅影响当前分支后续回答。' : samplingHelp}
                      </p>
                      <label className="field inline-config-field">联网搜索<select value={branch.config.search} disabled={busy} onChange={e => onUpdateConfig({ search: e.target.value as Branch['config']['search'] })}>
                          <option value="auto">{SEARCH_MODE_LABELS.auto}</option>
                          <option value="native" disabled={!model?.nativeSearch || connections.find(c => c.id === model.connectionId)?.protocol === 'chat'}>{SEARCH_MODE_LABELS.native}</option>
                          <option value="exa" disabled={!model?.tools || !hasExaKey}>{SEARCH_MODE_LABELS.exa}</option>
                          <option value="ollama" disabled={!model?.tools || !ollamaSearchConfigured}>{SEARCH_MODE_LABELS.ollama}</option>
                          <option value="tavily" disabled={!model?.tools}>{SEARCH_MODE_LABELS.tavily}</option>
                          <option value="firecrawl" disabled={!model?.tools}>{SEARCH_MODE_LABELS.firecrawl}</option>
                          <option value="anysearch" disabled={!model?.tools}>{SEARCH_MODE_LABELS.anysearch}</option>
                          <option value="deepseek" disabled={!model?.tools || !deepseekSearchConfigured}>{SEARCH_MODE_LABELS.deepseek}（按次计费）</option>
                          <option value="off">{SEARCH_MODE_LABELS.off}</option>
                        </select>
                      </label>
                      <label className="field inline-config-field">读取网页<select aria-label="读取网页" value={webFetchMode} disabled={busy} onChange={e => onUpdateConfig({ webFetch: e.target.value as Branch['config']['webFetch'] })}>
                          <option value="auto">自动（默认）</option>
                          <option value="exa" disabled={!hasExaKey}>Exa</option>
                          <option value="ollama" disabled={!ollamaSearchConfigured}>Ollama Cloud</option>
                          <option value="tavily">Tavily</option>
                          <option value="firecrawl">Firecrawl</option>
                          <option value="anysearch">AnySearch</option>
                          <option value="deepseek" disabled={!deepseekSearchConfigured}>{WEB_FETCH_LABELS.deepseek}（按次计费）</option>
                          <option value="local">本地读取</option>
                          <option value="off">关闭</option>
                        </select>
                      </label>
                      <label className="field">系统提示词 / 角色预设<select aria-label="系统提示词预设" value={promptPresets.find(p => p.content === branch.config.system)?.id || ''} disabled={busy} onChange={e => { const preset = promptPresets.find(p => p.id === e.target.value); if (preset) onUpdateConfig({ system: preset.content }); }}>
                          <option value="">自定义提示词</option>
                          {promptPresets.map(p => <option key={p.id} value={p.id}>
                            {p.name}
                          </option>)}
                        </select>
                      </label>
                      <label className="field">系统提示词<textarea aria-label="系统提示词" value={branch.config.system} disabled={busy} onChange={e => onUpdateConfig({ system: e.target.value })} rows={4}/>
                      </label>
                      <button disabled={busy || userTurnCount < 3} onClick={() => { setOptions(false); onCompress(); }}>
                        <BookOpen size={14}/>压缩较早历史</button>
                      <p className="muted">保留最近至少两轮，并继续保留到上下文窗口 10% 或 50k token（取较小值）。创意写作摘要还会保留设定与风格。推理展示取决于服务返回内容。</p>
                      {!!backgroundUsage?.length && <details className="background-usage">
                        <summary>标题与压缩用量</summary>
                        {backgroundUsage!.map((u,i) => <p key={i}>
                          {u.kind === "title" ? "标题" : "压缩"} · {models.find(m => m.id === u.modelId)?.name || "历史模型"}
                          <br/>
                          {u.usage.input} 输入 / {u.usage.output} 输出 token</p>)}
                      </details>}
                    </div>}
                  </div>
                </div>
                <button className={`search-toggle ${networkingEnabled ? 'enabled' : ''} ${networkUnavailable ? 'unavailable' : ''}`} aria-label="联网" aria-pressed={networkingEnabled} disabled={busy} title={networkUnavailable ? '自动联网搜索未配置，并且当前模型不支持工具调用；请配置搜索服务或启用模型工具调用。' : !networkingEnabled ? '点击同时启用联网搜索和读取网页' : branch.config.search === 'off' ? '读取网页已启用；点击关闭联网搜索和读取网页' : effectiveSearch === 'native' ? '原生搜索已启用；联网搜索和读取网页可在会话选项中分别配置，点击全部关闭' : effectiveSearch === 'exa' ? 'Exa 搜索已启用；联网搜索和读取网页可在会话选项中分别配置，点击全部关闭' : effectiveSearch === 'ollama' ? 'Ollama Cloud Web Search 已启用；联网搜索和读取网页可在会话选项中分别配置，点击全部关闭' : effectiveSearch === 'tavily' ? 'Tavily 搜索已启用；联网搜索和读取网页可在会话选项中分别配置，点击全部关闭' : effectiveSearch === 'firecrawl' ? 'Firecrawl 搜索已启用；联网搜索和读取网页可在会话选项中分别配置，点击全部关闭' : effectiveSearch === 'deepseek' ? 'DeepSeek 搜索已启用，按次计费；联网搜索和读取网页可在会话选项中分别配置，点击全部关闭' : effectiveSearch === 'anysearch' ? 'AnySearch 搜索已启用；联网搜索和读取网页可在会话选项中分别配置，点击全部关闭' : '联网搜索和读取网页已启用；点击全部关闭'} onClick={() => onUpdateConfig(networkingEnabled ? { search: 'off', webFetch: 'off' } : { search: defaultSearch, webFetch: 'auto' })}>
                  {networkingEnabled ? '联网搜索' : '联网搜索：关'}
                </button>
                <div className="composer-models">
                  <div className="model-selector">
                    <ModelPicker model={model} models={models} connections={connections} favorites={favoriteModels} recent={recentModels} disabled={busy}
                      onSelect={m => onUpdateConfig({ modelId: m.id, effort: m.efforts.includes(branch.config.effort) ? branch.config.effort : defaultModelEffort(m),
                        // Switching model keeps an explicit "off" but otherwise returns to the
                        // user's preferred search mode: the old provider may not suit the new model.
                        budget: Math.min(branch.config.budget, Math.max(1024, (m.maxOutput || 8192) - 1)), search: branch.config.search === 'off' ? 'off' : defaultSearch })}
                      onToggleFavorite={onToggleFavorite}/>
                  </div>
                  <div className="reasoning-selector">
                    {model?.reasoning === 'budget' ? <select aria-label="思考等级" title="思考预算（token）" value={branch.config.budget} disabled={busy} onChange={e => onUpdateConfig({ budget: Number(e.target.value) })}>
                      {!([1024,2048,4096,8192].includes(branch.config.budget)) && <option value={branch.config.budget}>
                        {branch.config.budget}
                      </option>}
                      {[1024,2048,4096,8192].map(budget => <option key={budget} value={budget} disabled={budget >= model.maxOutput}>
                        {budget}
                      </option>)}
                    </select> : <select aria-label="思考等级" title={model?.reasoning === 'effort' ? '选择当前模型的思考等级' : '当前模型未配置思考等级能力'} value={model?.reasoning === 'effort' ? branch.config.effort : 'auto'} disabled={busy || model?.reasoning !== 'effort'} onChange={e => onUpdateConfig({ effort: e.target.value })}>
                      <option value="auto" title="不发送思考等级，由服务自己决定">
                        {model?.reasoning === 'effort' ? 'auto' : '不支持'}
                      </option>
                      {/* none 是明确关闭思考，与 auto（不发送、由服务决定）不同，必须能选。 */}
                      {model?.reasoning === 'effort' && model.efforts.filter(Boolean).map(level => <option key={level} value={level} title={level === EFFORT_OFF ? '关闭思考' : undefined}>
                        {level}
                      </option>)}
                    </select>}
                  </div>
                </div>
                {tokenBadge}
                {busy ? <button className="send-button stop" title="停止生成" onClick={onStop}>
                  <Square size={15} fill="currentColor"/>
                </button> : <button className="send-button" disabled={pending || !model || (!text.trim() && !branch.draftAttachments.length)} title={overWindow ? '超出模型窗口：发送时会先问你是否分段摘要' : '发送消息'} onClick={onSend}>
                  <ArrowUp size={20}/>
                </button>}
              </div>
            </div>
          </> : <div className="empty-composer">
            <span>准备好开始了？</span>
            <button onClick={onNewChat}>
              <Plus size={16}/>新建对话</button>
          </div>}
        </div>
        {inputMenu && createPortal(<div ref={inputMenuRef} className="popover conversation-popover composer-context-menu" role="menu"
          style={{ position: 'fixed', top: Math.min(inputMenu.y, Math.max(8, window.innerHeight - 310)), left: Math.min(inputMenu.x, Math.max(8, window.innerWidth - 230)) }}>
          <button role="menuitem" disabled={!hasSelection} onClick={cutSelection}><Scissors size={14}/>剪切</button>
          <button role="menuitem" disabled={!text} title="有选区时复制选区，否则复制整段草稿" onClick={copyDraft}><Copy size={14}/>复制</button>
          <button role="menuitem" onClick={pasteDraft}><ClipboardPaste size={14}/>粘贴</button>
          <button role="menuitem" disabled={!text} onClick={selectAll}><TextSelect size={14}/>全选</button>
          <div className="menu-separator"/>
          <button role="menuitem" disabled={!text && !draftAttachments.length} onClick={() => { closeInputMenu(); insertDraft('', 0); }}><Eraser size={14}/>清空草稿</button>
          <button role="menuitem" onClick={() => { closeInputMenu(); fileRef.current?.click(); }}><ImagePlus size={14}/>添加图片或附件</button>
          <button role="menuitem" disabled={busy || pending || !model || (!text.trim() && !draftAttachments.length)} onClick={() => { closeInputMenu(); onSend(); }}><ArrowUp size={14}/>发送</button>
          <button role="menuitem" onClick={() => { closeInputMenu(); setOptions(true); }}><SettingsIcon size={14}/>会话选项</button>
        </div>, document.body)}
      </>;
}
