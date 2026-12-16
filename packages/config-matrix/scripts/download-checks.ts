// People exports use fixed, machine-readable column keys. Inspect only a
// bounded header and never put header or row values in the CI artifact.
export async function supervisorHeader(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return false;
  try {
    const decoder = new TextDecoder();
    let header = '';
    while (header.length < 2048) {
      const chunk = await reader.read();
      if (chunk.done) break;
      header += decoder.decode(chunk.value.subarray(0, 2048), { stream: true });
      if (header.includes('\n')) break;
    }
    const first = header.split('\n')[0]!.trim();
    if (!header.includes('\n') || first.length >= 2048) return false;
    const columns = first.split(',').map((col) => col.trim().replace(/^"|"$/g, ''));
    return (
      columns[0] === 'employee_number' &&
      !columns.some((col) =>
        ['pay_type', 'overtime_exempt', 'wage_per_hour', 'salary_per_year'].includes(col),
      )
    );
  } finally {
    await reader.cancel();
  }
}

// Check only the ZIP local file signature. Never buffer or persist exported records.
export async function zipHeader(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return false;
  try {
    if (!/^application\/zip(?:;|$)/i.test(response.headers.get('content-type') ?? '')) return false;
    const signature = [0x50, 0x4b, 3, 4];
    let offset = 0;
    while (offset < signature.length) {
      const { value, done } = await reader.read();
      if (done) return false;
      for (const byte of value.subarray(0, signature.length - offset))
        if (byte !== signature[offset++]) return false;
    }
    return true;
  } finally {
    await reader.cancel();
  }
}
