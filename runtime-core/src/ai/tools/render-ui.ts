import { compatibleRenderUiSectionSchema } from '../../a2ui/input-schema.js';
import {randomUUID} from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Tool } from '../../types.js';
import {
  A2UI_MIME_TYPE,
  compileRenderUiToA2ui,
  formatA2UIBytes,
  RENDER_UI_SECTION_KINDS,
  sanitizeA2UIIdPart,
} from '../../a2ui/index.js';
import { assertWorkspacePath } from '../permissions/workspace.js';
import { getConfigDir } from '../../utils/config.js';
import type { WorkspaceToolOptions } from './read.js';

export function createRenderUiTool(options: WorkspaceToolOptions = {}): Tool {
  const cwd = options.cwd ?? process.cwd();
  const allowOutsideCwd = options.allowOutsideCwd ?? false;
  const artifactRoot = options.artifactRoot ?? getConfigDir('artifacts');

  return {
    permission: 'write',
    definition: {
      name: 'render_ui',
      description: [
        '适用于“把销售数据做成图表”“做个指标看板”“明细可以筛选”等自然语言目标；不要求用户点名工具名。仅使用已提供或经授权读取的数据，不编造数据或自动填充样例；用户明确的纯文本、正式报告和技能交付要求优先。表格筛选和 CSV 导出是内置本地功能，不添加 schema 未支持的 filters/actions/export 字段，不声称用户已下载文件；仍遵守当前工具权限与审批。',
        `生成 A2UI 1.0 分析卡片 artifact（支持图表、表格本地筛选和 CSV 导出）。sections 必须使用 kind 字段，支持 ${RENDER_UI_SECTION_KINDS.join('/')}；text 正文使用 content 字段。禁止表单、脚本、链接、事件和自定义样式。`,
        '返回短 JSON ack；完整 UI payload 会写入 output_path 指向的 .a2ui.json 文件。',
      ].join('\n'),
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'UI 标题' },
          output_path: { type: 'string', description: '可选，.a2ui.json 输出路径；缺省写入用户级小 K artifacts 目录' },
          task_id: { type: 'string', description: '可选，用于生成稳定 surfaceId' },
          data: { type: 'object', description: '可选，原始数据；compiler 只写入组件实际引用的数据' },
          sections: {
            type: 'array',
            description: `只读 section 列表。每项必须使用 kind 字段，支持 ${RENDER_UI_SECTION_KINDS.join('/')}。`,
            items: compatibleRenderUiSectionSchema,
          },
        },
        required: ['title', 'sections'],
      },
    },
    async execute(input, context) {
      const taskId = typeof input.task_id === 'string' && input.task_id.trim()
        ? input.task_id.trim()
        : context?.session?.sessionId ?? 'local';
      const toolUseId = `tool_${randomUUID()}`;
      const compiled = compileRenderUiToA2ui(input as never, { taskId, toolUseId });
      const defaultFilename = `${sanitizeA2UIIdPart(compiled.surfaceId)}.a2ui.json`;
      const explicitOutputPath = typeof input.output_path === 'string' ? input.output_path.trim() : '';
      const requestedPath = explicitOutputPath || join(artifactRoot, defaultFilename);
      const outputPath = explicitOutputPath
        ? assertWorkspacePath(requestedPath, cwd, 'write', allowOutsideCwd, options.outsideCwdGuard)
        : requestedPath;
      if (!outputPath.endsWith('.a2ui.json')) {
        throw new Error('output_path 必须以 .a2ui.json 结尾');
      }

      const payload = JSON.stringify(compiled.messages);
      mkdirSync(dirname(outputPath), { recursive: true });
      const tmp = join(dirname(outputPath), `.kteam-a2ui-${randomUUID()}.tmp`);
      writeFileSync(tmp, payload, 'utf8');
      renameSync(tmp, outputPath);

      const title = typeof input.title === 'string' ? input.title : 'A2UI';
      return JSON.stringify({
        ok: true,
        surfaceId: compiled.surfaceId,
        artifactId: `artifact_${compiled.surfaceId}`,
        artifactPath: outputPath,
        output_path: outputPath,
        title,
        mimeType: A2UI_MIME_TYPE,
        componentCount: compiled.componentCount,
        payloadSize: formatA2UIBytes(compiled.payloadBytes),
        artifacts: [{
          artifactId: `artifact_${compiled.surfaceId}`,
          type: 'artifact',
          title,
          key: outputPath,
          filename: basename(outputPath),
          mime_type: A2UI_MIME_TYPE,
          size: compiled.payloadBytes,
          display: 'inline',
        }],
      });
    },
  };
}
