export function readComposerFile(file:File){
 return new Promise<string>((resolve,reject)=>{
  const reader=new FileReader();
  reader.onload=()=>resolve(String(reader.result).split(',')[1]??'');
  reader.onerror=reader.onabort=()=>reject(Error('attachment_read_failed'));
  reader.readAsDataURL(file);
 });
}
