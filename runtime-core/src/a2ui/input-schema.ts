const renderUiSectionSchema = {
  oneOf: [
    { type: 'object', properties: { kind: {type:'string',enum:['chart']}, title: {type:'string',maxLength:1000}, chartType: {type:'string',enum:['bar','line']}, points: {type:'array',minItems:1,maxItems:100,items:{type:'object',properties:{label:{type:'string',maxLength:200},value:{type:'number',minimum:-1e15,maximum:1e15}},required:['label','value'],additionalProperties:false}} }, required:['kind','title','chartType','points'], additionalProperties:false },
    {
      type: 'object',
      description: '标题。必须使用 kind: "heading"。',
      properties: {
        kind: { type: 'string', enum: ['heading'] },
        text: { type: 'string', description: '标题文本' },
        level: { type: 'number', enum: [1, 2, 3], description: '标题级别，默认 2' },
      },
      required: ['kind', 'text'],
      additionalProperties: false,
    },
    {
      type: 'object',
      description: '说明文字。必须使用 kind: "text"，正文放在 content 字段。',
      properties: {
        kind: { type: 'string', enum: ['text'] },
        content: { type: 'string', description: '正文内容，不要使用 text 字段作为正式格式' },
      },
      required: ['kind', 'content'],
      additionalProperties: false,
    },
    {
      type: 'object',
      description: '指标卡。必须使用 kind: "metric"。',
      properties: {
        kind: { type: 'string', enum: ['metric'] },
        label: { type: 'string' },
        value: { oneOf: [{ type: 'string' }, { type: 'number' }] },
        change: { type: 'string' },
      },
      required: ['kind', 'label', 'value'],
      additionalProperties: false,
    },
    {
      type: 'object',
      description: '只读表格。必须使用 kind: "table"。',
      properties: {
        kind: { type: 'string', enum: ['table'] },
        columns: { type: 'array', items: { type: 'string' } },
        rows: { type: 'array', items: { type: 'array' } },
      },
      required: ['kind', 'columns', 'rows'],
      additionalProperties: false,
    },
    {
      type: 'object',
      description: '只读列表。必须使用 kind: "list"。',
      properties: {
        kind: { type: 'string', enum: ['list'] },
        items: { type: 'array', items: { type: 'string' } },
      },
      required: ['kind', 'items'],
      additionalProperties: false,
    },
    {
      type: 'object',
      description: '分隔线。必须使用 kind: "divider"。',
      properties: {
        kind: { type: 'string', enum: ['divider'] },
      },
      required: ['kind'],
      additionalProperties: false,
    },
  ],
};

// The compiler has always accepted these aliases. Describe them explicitly so
// full registry schema validation preserves that compatibility without bypasses.
export const compatibleRenderUiSectionSchema = {
  oneOf: renderUiSectionSchema.oneOf.map(section => {
    const properties: Record<string, unknown> = { ...section.properties, type: section.properties.kind };
    const required = section.required.filter(field => field !== 'kind');
    const allOf: Array<Record<string, unknown>> = [{ anyOf: [{ required: ['kind'] }, { required: ['type'] }] }];
    if (section.properties.kind.enum[0] === 'text') {
      properties.text = { type: 'string' };
      required.splice(required.indexOf('content'), 1);
      allOf.push({ anyOf: [{ required: ['content'] }, { required: ['text'] }] });
    }
    return { ...section, properties, required, allOf };
  }),
};

export const inlineCardSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    title: { type: 'string', description: '卡片标题' },
    sections: { type: 'array', items: compatibleRenderUiSectionSchema },
  },
  required: ['title', 'sections'],
};
