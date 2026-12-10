export interface Es3Problem { line: number; col: number; message: string }
export function es3Gate(source: string, label?: string): Es3Problem[];
