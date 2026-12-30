import React, { useEffect, useState } from "react";
import { ActivityIndicator, Image, StyleSheet, Text, View } from "react-native";
import { ImageOff, X } from "lucide-react-native";
import { File } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { draftPhotoKey, draftPhotoUri, retiredDraftPhotos } from "../../src/protocol/mobile-draft-photo";
import { clearCacheEntry, readCache } from "./storage";
import type { Computer } from "./transport";
import { TouchButton } from "./touch";

export type ReadingPhoto = { key: string; id: string; name: string; uri?: string; ready?: boolean };

export async function makeDraftThumbnail(type: string, data: string) {
  const context = ImageManipulator.manipulate("data:" + type + ";base64," + data, { maxWidth: 240, maxHeight: 240 });
  try {
    const image = await context.renderAsync();
    try {
      const result = await image.saveAsync({ base64: true, compress: 0.82, format: SaveFormat.JPEG });
      try {
        return result.base64 && draftPhotoUri("data:image/jpeg;base64," + result.base64);
      } finally {
        // saveAsync writes a new temporary file even with base64 enabled.
        new File(result.uri).delete();
      }
    } finally { image.release(); }
  } finally { context.release(); }
}

export const discardDraftPhoto = (computer: Computer, roomId: string, id: string) =>
  clearCacheEntry(computer, draftPhotoKey(roomId,id)).catch(() => {});

export async function retirePhotos(computer: Computer, ...args: Parameters<typeof retiredDraftPhotos>) {
  const roomId = args[0].input?.roomId;
  if (!roomId) return;
  await Promise.all(retiredDraftPhotos(...args).map(id => discardDraftPhoto(computer,roomId,id)));
}

type Props = {
  computer: Computer; roomId: string; id: string; position: number; progress?: ReadingPhoto;
  colors: { panel: string; user: string; muted: string; line: string; text: string; green: string };
  locked: boolean; removing: boolean; issue?: string; onRemove: () => void;
  guard: (computer: Computer, roomId: string) => () => boolean;
};

export function DraftPhoto({computer,roomId,id,position,progress,colors,locked,removing,issue,onRemove,guard}: Props) {
  const [uri,setUri] = useState(progress?.uri);
  const [loaded,setLoaded] = useState(false);
  const [failed,setFailed] = useState(false);
  useEffect(() => {
    if (progress) {
      if (progress.uri) setUri(progress.uri);
      return;
    }
    if (issue) return;
    if (uri) return;
    const current = guard(computer,roomId);
    let active = true;
    void readCache(computer,draftPhotoKey(roomId,id)).catch(() => undefined).then(value => {
      if (!active || !current()) return;
      const cached = draftPhotoUri(value);
      if (cached) setUri(cached);
      else setFailed(true);
    });
    return () => { active = false; };
  },[computer,roomId,id,guard,progress,issue,uri]);

  const source = progress?.uri ?? uri;
  const unavailable = failed || (progress?.ready && !source);
  const label = "第 " + position + " 张图片";
  const status = issue || (unavailable ? "预览不可用" : progress ? (progress.ready ? "正在上传" : "正在读取") : "");
  const disabled = locked || !!progress || removing;
  return <View style={styles.tile}>
    <View accessible accessibilityRole="image" accessibilityLabel={[label,status].filter(Boolean).join("，")}
      style={[styles.frame,{backgroundColor:colors.user,borderColor:colors.line}]}>
      {!!source && !failed && !issue && <Image source={{uri:source}} style={StyleSheet.absoluteFill}
        resizeMode="cover" onLoad={() => setLoaded(true)} onError={() => setFailed(true)} />}
      {issue || unavailable ? <>
        <ImageOff color={colors.muted} size={19} />
        <Text accessibilityRole={issue ? "alert" : undefined} style={[styles.caption,{color:colors.text}]}>{status}</Text>
      </> : !loaded ? <ActivityIndicator color={colors.green} /> : progress ?
        <View style={[styles.spinner,{backgroundColor:colors.panel}]}><ActivityIndicator size="small" color={colors.green}/></View> : null}
    </View>
    {!progress && <TouchButton accessibilityRole="button" accessibilityState={{disabled,busy:removing}}
      accessibilityLabel={(issue ? "移出草稿，" : "移除") + label} onPress={onRemove} disabled={disabled} style={styles.target}>
      <View style={[styles.icon,{backgroundColor:colors.text,borderColor:colors.panel,opacity:disabled&&!removing?0.62:1}]}>
        {removing ? <ActivityIndicator size="small" color={colors.panel}/> : <X size={15} strokeWidth={2.6} color={colors.panel}/>}
      </View>
    </TouchButton>}
  </View>;
}

const styles = StyleSheet.create({
  tile:{paddingTop:9,paddingRight:9,paddingBottom:5,marginRight:3},
  frame:{width:80,minHeight:80,alignItems:"center",justifyContent:"center",overflow:"hidden",borderRadius:14,borderWidth:StyleSheet.hairlineWidth},
  target:{position:"absolute",top:0,right:0,width:44,height:44,alignItems:"flex-end",justifyContent:"flex-start",padding:2},
  icon:{width:25,height:25,borderRadius:13,borderWidth:1.5,alignItems:"center",justifyContent:"center"},
  spinner:{position:"absolute",bottom:5,left:5,borderRadius:14,padding:3},
  caption:{fontSize:12,marginTop:4,textAlign:"center",paddingHorizontal:3},
});
