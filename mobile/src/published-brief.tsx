import { useDialog } from "./action-dialog";
import { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import {
  applyDailyCardUpdates,
  completedAttentionLabel,
  dailyReplyTextLimit,
  replacedReplySalutation,
  type AssistantDailyCard,
  type DailyCardUpdates,
  type DailyQuickReply,
} from "../../src/protocol/assistant-daily-card";
import { ToolButton, type ToolProps } from "./conversation-tools";

export function PublishedBrief({ card, roomId, messageId, onUpdate, ...props }: ToolProps & {
  card: AssistantDailyCard;
  roomId: string;
  messageId: string;
  onUpdate: () => void;
}) {
 const showDialog = useDialog();
  const { colors, call, mutate, disabled } = props;
  const [updates, setUpdates] = useState<DailyCardUpdates>({});
  const [draft, setDraft] = useState<{ reply: DailyQuickReply; choice: number; text: string; salutation?: string }>();
  const [address, setAddress] = useState<{ reply: DailyQuickReply; nickname: string }>();
  const [replies, setReplies] = useState<Record<string, DailyQuickReply>>({});
  const [original, setOriginal] = useState<string>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const live = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const brief = applyDailyCardUpdates([{ assistantDailyCard: card }], updates)[0]?.assistantDailyCard.brief;
  const locked = disabled || busy;
  if (!brief) return null;
  const act = async (action: () => Promise<void>) => {
    if (disabled || working.current || !live.current) return;
    working.current = true;
    setBusy(true);
    setError("");
    try { await action(); }
    catch (cause) {
      const code = cause instanceof Error ? cause.message : String(cause);
      setError(code === "mobile_method_forbidden" ? "请更新配对电脑上的 KTeam。" :
        code === "daily_address_changed" || code === "daily_reply_changed" ? "内容已更新，请刷新会话并重新核对。" :
          code === "mobile_operation_unknown" ? "回复结果待核对，请勿重复发送。" : code);
      onUpdate();
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  const replyActions = (reply: DailyQuickReply) => {
    const saved = replies[reply.key];
    const current = saved && (saved.address?.revision ?? 0) > (reply.address?.revision ?? 0) ? saved : reply;
    if (reply.receipt) return <Text selectable style={{ color: colors.muted }}>
      {reply.receipt.status === "sent" ? "已发送" : "发送结果待核对"} · {reply.receipt.text}
    </Text>;
    return <View style={styles.stack}>
      {current.choices.map((text, choice) => <ToolButton key={choice} colors={colors} disabled={locked}
        onPress={() => { setAddress(undefined); setDraft({ reply: current, choice, text }); }}>
        {text}
      </ToolButton>)}
      {current.address && <ToolButton colors={colors} disabled={locked}
        onPress={() => { setDraft(undefined); setAddress({ reply: current, nickname: current.address?.nickname ?? "" }); }}>
        管理称呼
      </ToolButton>}
    </View>;
  };
  return <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
    <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>{brief.title}</Text>
    {!!error && <Text accessibilityRole="alert" style={{ color: colors.text }}>{error}</Text>}
    {draft && <View style={[styles.card, { borderColor: colors.line }]}>
      <Text style={{ color: colors.text }}>回复给 {draft.reply.recipient}</Text>
      <TextInput multiline accessibilityLabel="回复内容" value={draft.text} maxLength={dailyReplyTextLimit}
        onChangeText={text => setDraft({ ...draft, text, salutation: replacedReplySalutation(draft.text, text) ?? draft.salutation })}
        style={[styles.input, { color: colors.text, borderColor: colors.line }]} />
      <View style={styles.actions}>
        <ToolButton colors={colors} disabled={busy} onPress={() => setDraft(undefined)}>取消</ToolButton>
        <ToolButton colors={colors} disabled={locked || !draft.text.trim()} onPress={() => {
          showDialog("确认发送回复", draft.reply.recipient, [
            { text: "取消", style: "cancel" },
            { text: "发送", onPress: () => void act(async () => {
              const { reply, choice, text, salutation } = draft;
              const receipt = await mutate("dailyWork.cardReply", {
                roomId, messageId, itemId: reply.itemId, choice, editedText: text.trim(),
                addressRevision: reply.address?.revision ?? 0, ...(salutation ? { editedSalutation: salutation } : {}),
              });
              setUpdates(current => ({ ...current, replyReceipts: { ...current.replyReceipts, [reply.key]: receipt } }));
              setDraft(undefined);
              onUpdate();
            }) },
          ]);
        }}>确认发送</ToolButton>
      </View>
    </View>}
    {address?.reply.address && <View style={[styles.card, { borderColor: colors.line }]}>
      <Text style={{ color: colors.text }}>编辑 {address.reply.address.name} 的称呼</Text>
      <TextInput accessibilityLabel="联系人称呼" value={address.nickname} maxLength={64}
        onChangeText={nickname => setAddress({ ...address, nickname })}
        style={[styles.input, { color: colors.text, borderColor: colors.line }]} />
      <View style={styles.actions}>
        <ToolButton colors={colors} disabled={busy} onPress={() => setAddress(undefined)}>取消</ToolButton>
        <ToolButton colors={colors} disabled={locked} onPress={() => void act(async () => {
          const result = await mutate("dailyWork.cardAddress", {
            roomId, messageId, itemId: address.reply.itemId, nickname: address.nickname.trim(),
            expectedRevision: address.reply.address?.revision ?? 0,
          });
          if (result.reply) setReplies(current => ({ ...current, [address.reply.key]: result.reply }));
          if (result.conflict) setError("称呼已在别处修改，请重新核对。");
          setAddress(undefined);
          onUpdate();
        })}>保存称呼</ToolButton>
      </View>
    </View>}
    {original !== undefined && <View style={[styles.card, { borderColor: colors.line }]}>
      <ToolButton colors={colors} onPress={() => setOriginal(undefined)}>收起原消息</ToolButton>
      <Text selectable style={{ color: colors.text }}>{original}</Text>
    </View>}
    {brief.attention.map(row => <View key={row.id} style={[styles.card, { borderColor: colors.line }]}>
      <Text style={{ color: colors.text, fontWeight: "600" }}>{row.label} · {row.title}</Text>
      <Text selectable style={{ color: colors.muted }}>{row.detail}</Text>
      {!!completedAttentionLabel(row) && <Text style={{ color: colors.green }}>{completedAttentionLabel(row)}</Text>}
      {row.reply && (!row.state.handled || row.reply.receipt) && replyActions(row.reply)}
      <View style={styles.actions}>
        {row.expandable && <ToolButton colors={colors} disabled={locked} onPress={() => void act(async () => {
          const result = await call("dailyWork.cardOriginal", { roomId, messageId, itemId: row.id });
          setOriginal(result.text);
        })}>查看全文</ToolButton>}
        {row.reply?.receipt?.status !== "sent" && <ToolButton colors={colors} disabled={locked} onPress={() => void act(async () => {
          const result = await mutate("dailyWork.cardAttention", {
            roomId, messageId, itemId: row.id, handled: !row.state.handled, expectedRevision: row.state.revision,
          });
          setUpdates(current => ({ ...current, attentionStates: { ...current.attentionStates, [row.id]: result.state } }));
          if (result.conflict) setError("这条待办已在别处更新。");
          onUpdate();
        })}>{row.state.handled ? "恢复待处理" : "标为已处理"}</ToolButton>}
      </View>
    </View>)}
    {brief.agenda.map(row => <View key={row.id} style={[styles.card, { borderColor: colors.line }]}>
      <Text style={{ color: colors.text }}>{row.start}{row.end ? " – " + row.end : ""} · {row.title}</Text>
      {!!row.detail && <Text style={{ color: colors.muted }}>{row.detail}</Text>}
      {row.conflict && <Text style={{ color: colors.muted }}>与其他日程冲突</Text>}
      {row.reply && replyActions(row.reply)}
    </View>)}
    {brief.notes.map((row, index) => <Text key={index} style={{ color: colors.text }}>{row.label} · {row.title}</Text>)}
    {brief.coverage.map((row, index) => <Text key={index} style={{ color: colors.muted }}>{row}</Text>)}
  </ScrollView>;
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12, paddingBottom: 40 },
  title: { fontWeight: "600", fontSize: 19 },
  card: { padding: 12, gap: 8, borderWidth: StyleSheet.hairlineWidth, borderRadius: 14 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  stack: { gap: 6 },
  input: { padding: 8, borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, minHeight: 44 },
});
