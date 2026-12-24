export function relative(date:string,zh:boolean,now=Date.now()){
 const sec=Math.round((Date.parse(date)-now)/1000)
 for(const [unit,value] of [['year',31536000],['month',2592000],['day',86400],['hour',3600],['minute',60]] as const){
  if(Math.abs(sec)>=value)return new Intl.RelativeTimeFormat(zh?'zh-CN':'en',{style:'short'}).format(Math.trunc(sec/value),unit)
 }
 return zh?'刚刚':'just now'
}
