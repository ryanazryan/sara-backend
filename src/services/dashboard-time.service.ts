// UTC bounds of the user's current local calendar day, not a fixed 24-hour range.
// Search around local midnight so DST-short/long days and midnight gaps work.
export function localDayBounds(timeZone:string,now=new Date()):{date:string;from:string;to:string}{
  const fmt=new Intl.DateTimeFormat("en-US",{timeZone,calendar:"gregory",numberingSystem:"latn",year:"numeric",month:"2-digit",day:"2-digit"});
  const dateAt=(ms:number)=>{const p=fmt.formatToParts(ms);const part=(k:string)=>p.find(x=>x.type===k)?.value??"";return `${part("year").padStart(4,"0")}-${part("month")}-${part("day")}`;};
  const date=dateAt(now.getTime());
  const midnight=Date.parse(`${date}T00:00:00Z`);
  const next=new Date(midnight+86_400_000).toISOString().slice(0,10);
  const boundary=(target:string,center:number)=>{
    let lo=center-172_800_000,hi=center+172_800_000;
    while(hi-lo>1){const mid=Math.floor((lo+hi)/2);if(dateAt(mid)>=target)hi=mid;else lo=mid;}
    return new Date(hi).toISOString().slice(0,19)+"Z";
  };
  return {date,from:boundary(date,midnight),to:boundary(next,midnight+86_400_000)};
}
export const utcSql=(iso:string)=>iso.slice(0,19).replace("T"," ");
