import { memo, useEffect, useRef } from "react";
import { Animated, Easing, View, StyleSheet } from "react-native";
import { UserRound, UsersRound } from "lucide-react-native";
import { SvgXml } from "react-native-svg";
import { botAngle, botFamily, type BotAngle, type BotAppearanceIdentity, type BotFamily } from "../../src/bot-appearance";
import { activityCues, type ActivityCue } from "../../src/protocol/group-activity";

const art: Record<BotFamily, Record<BotAngle, string>> = {
  k: {
    front: require("../../desktop/renderer/public/brand/bot-v3/k-front.svg"),
    left34: require("../../desktop/renderer/public/brand/bot-v3/k-left34.svg"),
    right34: require("../../desktop/renderer/public/brand/bot-v3/k-right34.svg"),
    left: require("../../desktop/renderer/public/brand/bot-v3/k-left.svg"),
    right: require("../../desktop/renderer/public/brand/bot-v3/k-right.svg"),
    up: require("../../desktop/renderer/public/brand/bot-v3/k-up.svg"),
    down: require("../../desktop/renderer/public/brand/bot-v3/k-down.svg"),
  },
  dev: {
    front: require("../../desktop/renderer/public/brand/bot-v3/dev-front.svg"),
    left34: require("../../desktop/renderer/public/brand/bot-v3/dev-left34.svg"),
    right34: require("../../desktop/renderer/public/brand/bot-v3/dev-right34.svg"),
    left: require("../../desktop/renderer/public/brand/bot-v3/dev-left.svg"),
    right: require("../../desktop/renderer/public/brand/bot-v3/dev-right.svg"),
    up: require("../../desktop/renderer/public/brand/bot-v3/dev-up.svg"),
    down: require("../../desktop/renderer/public/brand/bot-v3/dev-down.svg"),
  },
  design: {
    front: require("../../desktop/renderer/public/brand/bot-v3/design-front.svg"),
    left34: require("../../desktop/renderer/public/brand/bot-v3/design-left34.svg"),
    right34: require("../../desktop/renderer/public/brand/bot-v3/design-right34.svg"),
    left: require("../../desktop/renderer/public/brand/bot-v3/design-left.svg"),
    right: require("../../desktop/renderer/public/brand/bot-v3/design-right.svg"),
    up: require("../../desktop/renderer/public/brand/bot-v3/design-up.svg"),
    down: require("../../desktop/renderer/public/brand/bot-v3/design-down.svg"),
  },
  pm: {
    front: require("../../desktop/renderer/public/brand/bot-v3/pm-front.svg"),
    left34: require("../../desktop/renderer/public/brand/bot-v3/pm-left34.svg"),
    right34: require("../../desktop/renderer/public/brand/bot-v3/pm-right34.svg"),
    left: require("../../desktop/renderer/public/brand/bot-v3/pm-left.svg"),
    right: require("../../desktop/renderer/public/brand/bot-v3/pm-right.svg"),
    up: require("../../desktop/renderer/public/brand/bot-v3/pm-up.svg"),
    down: require("../../desktop/renderer/public/brand/bot-v3/pm-down.svg"),
  },
  data: {
    front: require("../../desktop/renderer/public/brand/bot-v3/data-front.svg"),
    left34: require("../../desktop/renderer/public/brand/bot-v3/data-left34.svg"),
    right34: require("../../desktop/renderer/public/brand/bot-v3/data-right34.svg"),
    left: require("../../desktop/renderer/public/brand/bot-v3/data-left.svg"),
    right: require("../../desktop/renderer/public/brand/bot-v3/data-right.svg"),
    up: require("../../desktop/renderer/public/brand/bot-v3/data-up.svg"),
    down: require("../../desktop/renderer/public/brand/bot-v3/data-down.svg"),
  },
  qa: {
    front: require("../../desktop/renderer/public/brand/bot-v3/qa-front.svg"),
    left34: require("../../desktop/renderer/public/brand/bot-v3/qa-left34.svg"),
    right34: require("../../desktop/renderer/public/brand/bot-v3/qa-right34.svg"),
    left: require("../../desktop/renderer/public/brand/bot-v3/qa-left.svg"),
    right: require("../../desktop/renderer/public/brand/bot-v3/qa-right.svg"),
    up: require("../../desktop/renderer/public/brand/bot-v3/qa-up.svg"),
    down: require("../../desktop/renderer/public/brand/bot-v3/qa-down.svg"),
  },
};

const gestures: Partial<Record<ActivityCue, { y: number; tilt: number; scale: number; duration: number }>> = {
  "file-read": { y: 2, tilt: 6, scale: 1, duration: 600 },
  "file-write": { y: 2, tilt: 8, scale: 1, duration: 590 },
  command: { y: 2, tilt: 0, scale: 0.94, duration: 480 },
  "web-search": { y: -4, tilt: -8, scale: 1.03, duration: 680 },
  "web-fetch": { y: 2, tilt: 5, scale: 1, duration: 610 },
  model: { y: -3, tilt: -3, scale: 1.04, duration: 840 },
  busy: { y: -2, tilt: 4, scale: 1.02, duration: 760 },
  idle: { y: 0, tilt: 0, scale: 1.04, duration: 1650 },
  group: { y: -5, tilt: -8, scale: 1.06, duration: 670 },
};

type AvatarProps = BotAppearanceIdentity & {
  size?: number;
  human?: boolean;
  cue?: ActivityCue;
  motion?: boolean;
  motionKey?: string;
  background?: string;
  color?: string;
};

export const MobileAvatar = memo(function MobileAvatar({ name, id, description, isAssistant,
  human = false, size = 38, cue, motion = false, motionKey, background, color }: AvatarProps) {
  const pulse = useRef(new Animated.Value(0)).current;
  const gesture = !human && motion && cue ? gestures[cue] : undefined;
  useEffect(() => {
    if (!gesture) return;
    const timing = (toValue: number, duration: number) => Animated.timing(pulse, {
      toValue, duration, easing: Easing.inOut(Easing.ease), useNativeDriver: true, isInteraction: false,
    });
    const animation = Animated.sequence([timing(1, gesture.duration * 0.45), timing(0, gesture.duration * 0.55)]);
    const running = cue === "group" ? animation : Animated.loop(animation);
    running.start();
    return () => { running.stop(); pulse.setValue(0); };
  }, [pulse, gesture, cue, motionKey]);

  const identity = { name, id, description, isAssistant };
  const family = botFamily(identity);
  const angle = cue ? activityCues[cue].pose : botAngle(identity);
  const transform = gesture ? [
    { translateY: pulse.interpolate({ inputRange: [0, 1], outputRange: [0, gesture.y] }) },
    { rotate: pulse.interpolate({ inputRange: [0, 1], outputRange: ["0deg", `${gesture.tilt}deg`] }) },
    { scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, gesture.scale] }) },
  ] : undefined;
  const label = cue ? `${name}，${activityCues[cue].label}` : `${name}的头像`;
  return (
    <Animated.View accessible accessibilityRole="image" accessibilityLabel={label}
      style={[styles.avatar, { width: size, height: size, transform }, human && { backgroundColor: background }]}>
      {human ? <UserRound size={Math.round(size * 0.52)} color={color} /> :
        <View pointerEvents="none"><SvgXml xml={art[family][angle]} width={size} height={size} /></View>}
    </Animated.View>
  );
});

export function MobileGroupPortrait({ ids, bots, color }: {
  ids: readonly string[];
  bots: Array<BotAppearanceIdentity & { id: string }>;
  color: string;
}) {
  const portrait = ids.slice(0, 4);
  return (
    <View style={styles.portrait} accessible accessibilityRole="image" accessibilityLabel="群成员头像">
      {!portrait.length ? <UsersRound size={24} color={color} /> :
        [portrait.slice(0, 2), portrait.slice(2)].filter(row => row.length).map(row => (
          <View key={row[0]} style={styles.portraitRow}>
            {row.map(id => {
              const bot = bots.find(member => member.id === id);
              return <MobileAvatar key={id} {...bot} id={id} name={bot?.name ?? "群成员"}
                size={portrait.length === 1 ? 38 : 20} />;
            })}
          </View>
        ))}
    </View>
  );
}

const styles = StyleSheet.create({
  avatar: { borderRadius: 100, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  portrait: { width: 42, height: 40, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  portraitRow: { flexDirection: "row", justifyContent: "center", gap: 2 },
});
