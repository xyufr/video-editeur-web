// Lightweight dialog trigger state so Toolbar can open lazy-loaded dialogs without eagerly bundling them.
import { create } from 'zustand';
import { useEditor } from '../../state/store';

export type AiTab = 'transcribe' | 'translate' | 'bilingual' | 'models';
export type SubtitleToolKind = 'offset' | 'replace' | 'duplicate';

interface DialogTriggersState {
  aiTab: AiTab | null;
  subtitleTool: SubtitleToolKind | null;
  setAiTab: (tab: AiTab | null) => void;
  setSubtitleTool: (tool: SubtitleToolKind | null) => void;
}

export const useDialogTriggers = create<DialogTriggersState>((set) => ({
  aiTab: null,
  subtitleTool: null,
  setAiTab: (aiTab) => set({ aiTab }),
  setSubtitleTool: (subtitleTool) => set({ subtitleTool }),
}));

export function openAiDialog(tab: AiTab) {
  useDialogTriggers.getState().setAiTab(tab);
  useEditor.getState().setDialog('ai');
}

export function openSubtitleTools(tool: SubtitleToolKind) {
  useDialogTriggers.getState().setSubtitleTool(tool);
}
