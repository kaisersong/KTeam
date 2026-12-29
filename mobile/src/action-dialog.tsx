import React, { createContext, useCallback, useContext, useState } from "react";
import { Alert, Keyboard, Modal, Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View, type AlertButton } from "react-native";
import { TouchButton } from "./touch";

type Dialog = { title: string; message?: string; buttons: AlertButton[] };
type ShowDialog = (title: string, message?: string, buttons?: AlertButton[]) => void;

export const DialogContext = createContext<ShowDialog>(Alert.alert);
export const useDialog = () => useContext(DialogContext);

// Native Android alerts only have three slots. React Native Web has no alert UI.
export function useActionDialog(colors: {panel:string; text:string; line:string; green:string}) {
  const [dialog, setDialog] = useState<Dialog>();
  const {height,fontScale} = useWindowDimensions();
  const dismiss = useCallback(() => setDialog(undefined), []);
  const show = useCallback<ShowDialog>((title, message, buttons = [{text:"知道了"}]) => {
    if (Platform.OS === "ios" || (Platform.OS !== "web" && buttons.length <= 3)) {
      Alert.alert(title, message, buttons);
      return;
    }
    Keyboard.dismiss();
    setDialog({title, message, buttons});
  }, []);
  // Keep both choices in view while reading a long confirmation. A long
  // menu or large accessibility text can still use the entire scroll area.
  const fixed = dialog && dialog.buttons.length <= 3 && height >= (180 + 54 * dialog.buttons.length) * fontScale;
  const actions = dialog?.buttons.map((item,index) => (
    <TouchButton key={index} accessibilityRole="button" accessibilityLabel={item.text}
      style={[styles.action,{borderColor:colors.line}]} onPress={() => {
        dismiss();
        item.onPress?.();
      }}>
      <Text style={{fontSize:16,color:item.style==="cancel"?colors.text:item.style==="destructive"?"#c44040":colors.green}}>{item.text}</Text>
    </TouchButton>
  ));
  const view = dialog && (
    <Modal transparent animationType="fade" onRequestClose={dismiss}>
      <View style={styles.overlay}>
        <View style={[styles.panel, {backgroundColor:colors.panel}]}>
          <ScrollView keyboardShouldPersistTaps="handled" style={styles.content}>
            <Text accessibilityRole="header" style={[styles.title,{color:colors.text}]}>{dialog.title}</Text>
            {!!dialog.message && <Text style={[styles.message,{color:colors.text}]}>{dialog.message}</Text>}
            {!fixed && actions}
          </ScrollView>
          {fixed && actions}
        </View>
      </View>
    </Modal>
  );
  return {show, dismiss, view};
}

const styles = StyleSheet.create({
  overlay:{flex:1,backgroundColor:"#0e252970",justifyContent:"center",alignItems:"center",padding:18},
  panel:{borderRadius:22,width:"100%",maxWidth:420,maxHeight:"90%",overflow:"hidden"},
  content:{flexGrow:0,flexShrink:1},
  title:{padding:20,fontSize:18,fontWeight:"600",textAlign:"center"},
  message:{paddingHorizontal:20,paddingBottom:18,fontSize:15,lineHeight:23},
  action:{paddingHorizontal:16,minHeight:50,flexShrink:0,alignItems:"center",justifyContent:"center",borderTopWidth:StyleSheet.hairlineWidth},
});
