export function yzjTimestamp(value:unknown):number{
 if(typeof value==='number'&&Number.isFinite(value))return value<1e11?value*1000:value;
 if(typeof value==='string'&&/^(?:\d{10}|\d{13})$/.test(value))return yzjTimestamp(Number(value));
 if(typeof value==='string'&&/(?:Z|[+-]\d{2}:?\d{2})$/.test(value))return Date.parse(value);
 return NaN;
}
