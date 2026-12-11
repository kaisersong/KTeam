import { useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import type { PeerExchange } from "../../src/protocol/peer-exchange";
import { ToolButton, type ToolProps } from "./conversation-tools";

type PeerMessage = { messageId: string; sender: { logicalAgentId: string }; text: string };

export function PeerExchangesPanel({ roomId, originIds, bots, colors, call, disabled }: Pick<ToolProps, "colors" | "call" | "disabled"> & {
  roomId: string;
  originIds: string[];
  bots: { id: string; name: string }[];
}) {
  const [items, setItems] = useState<PeerExchange[]>();
  const [messages, setMessages] = useState<PeerMessage[]>();
  const [selected, setSelected] = useState<string>();
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const name = (id: string) => bots.find(bot => bot.id === id)?.name ?? "成员";
  useEffect(() => {
    if (disabled) return;
    let live = true;
    setError("");
    const request = selected
      ? call("peerExchanges.messages", { roomId, exchangeId: selected })
      : call("peerExchanges.list", { roomId, originIds });
    void request.then(data => {
      if (!live) return;
      if (selected) setMessages(data.messages);
      else setItems(data.exchanges);
    }).catch(cause => {
      if (!live) return;
      setItems(undefined);
      setMessages(undefined);
      setError(cause?.message === "mobile_method_forbidden" ? "请更新配对电脑上的 KTeam。" :
        "暂时无法读取成员消息，请稍后重试。");
    });
    return () => { live = false; };
  }, [call, disabled, roomId, originIds, selected, reload]);
  return <ScrollView contentContainerStyle={styles.page}>
    <View style={styles.actions}>
      {selected && <ToolButton colors={colors} onPress={() => {
        setSelected(undefined);
        setMessages(undefined);
      }}>返回往来记录</ToolButton>}
      <ToolButton colors={colors} disabled={disabled} onPress={() => setReload(value => value + 1)}>刷新</ToolButton>
    </View>
    {!!error && <Text accessibilityRole="alert" style={{ color: colors.muted }}>{error}</Text>}
    {disabled && <Text style={{ color: colors.muted }}>连接电脑后可查看往来记录。</Text>}
    {!disabled && !error && (selected ? !messages : !items) && <Text style={{ color: colors.muted }}>正在读取…</Text>}
    {!selected && items?.length === 0 && <Text style={{ color: colors.muted }}>最近的消息暂无成员往来。</Text>}
    {!selected && items?.map(exchange => <View key={exchange.id} style={[styles.card, { borderColor: colors.line }]}>
      <Text style={{ color: colors.text, fontWeight: "600" }}>
        {exchange.sentTo
          ? "已发消息给 " + (exchange.sentTo.botId ? name(exchange.sentTo.botId) : exchange.sentTo.groupName)
          : exchange.participantIds.map(name).join(" 和 ")}
      </Text>
      {exchange.handoffs?.map(line => <Text key={line.messageId} selectable style={{ color: colors.muted }}>
        {name(line.from)} → {name(line.to)} · {line.kind === "result" ? "交回" : "派工"} · {line.text}
      </Text>)}
      {!exchange.sentTo && <ToolButton colors={colors} disabled={disabled} onPress={() => setSelected(exchange.id)}>
        {exchange.state === "unknown" ? "消息结果待核对" : "查看 " + exchange.messageCount + " 条消息"}
      </ToolButton>}
    </View>)}
    {selected && messages?.map(message => <View key={message.messageId} style={[styles.card, { borderColor: colors.line }]}>
      <Text style={{ color: colors.green }}>{name(message.sender.logicalAgentId)}</Text>
      <Text selectable style={{ color: colors.text }}>{message.text}</Text>
    </View>)}
  </ScrollView>;
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12, paddingBottom: 40 },
  card: { padding: 12, gap: 8, borderWidth: StyleSheet.hairlineWidth, borderRadius: 14 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
