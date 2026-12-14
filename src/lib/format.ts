const formatter = new Intl.NumberFormat('en-IE',{style:'currency',currency:'EUR', minimumFractionDigits:2});
export const euro = (value:number) => formatter.format(Math.abs(value)<.005 ? 0 : value);
export const compact = (value:number) => Math.abs(value)>=1000 ? +(value/1000).toFixed(1)+'k' : String(+value.toFixed(2));
export const percent = (x:number) => (x*100).toFixed(1)+'%';
export const dateLabel = (iso:string) => new Date((iso.length===7?iso+'-01':iso)+'T00:00:00Z')
  .toLocaleDateString('en-GB',{timeZone:'UTC',day:iso.length===10?'numeric':undefined,month:'short',year:'numeric'});
export const chartTick = {fontSize:11, fill:'#536b82'};
export const tip = {background:'#fff',border:'1px solid #dce5ec',color:'#002c5f',fontSize:13,borderRadius:6};
