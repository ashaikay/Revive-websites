export type ImportLead = Record<string, unknown>;
export declare const LEAD_FIELDS: string[];
export declare const MAX_LEADS: number;
export declare class ImportError extends Error {}
export declare function csvRows(text: string): string[][];
export declare function leadsFromCsv(text: string): ImportLead[];
export declare function requestFromJson(text: string): { batchId: unknown; preview: unknown; leads: ImportLead[] };
export declare function leadsFromText(text: string): ImportLead[];
