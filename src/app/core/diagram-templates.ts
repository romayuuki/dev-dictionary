/** قوالب جاهزة لكتلة المخطط (صياغة Mermaid) */
export const DIAGRAM_TEMPLATES: { label: string; code: string }[] = [
  { label: 'خطوات (Flowchart)', code: 'graph TD\n  A[البداية] --> B{شرط؟}\n  B -->|نعم| C[نفّذ]\n  B -->|لا| D[توقف]' },
  { label: 'تسلسل (Sequence)', code: 'sequenceDiagram\n  User->>App: طلب\n  App->>API: GET /items\n  API-->>App: البيانات\n  App-->>User: عرض' },
  { label: 'أصناف (Class)', code: 'classDiagram\n  class Animal {\n    +name string\n    +speak()\n  }\n  Animal <|-- Dog' },
  { label: 'حالات (State)', code: 'stateDiagram-v2\n  [*] --> Loading\n  Loading --> Success\n  Loading --> Error\n  Error --> Loading' },
  { label: 'جداول (ER)', code: 'erDiagram\n  USER ||--o{ ORDER : places\n  ORDER ||--|{ ITEM : contains' },
  { label: 'خريطة ذهنية', code: 'mindmap\n  root((الفكرة))\n    فرع أول\n      تفصيلة\n    فرع ثان' },
];
