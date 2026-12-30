import { DialogContext, useActionDialog } from "./src/action-dialog";
import {DetailsPanel,MessageActions} from "./src/room-details";
import {useNoteDraft} from "./src/note-draft";
import type {MessageMark} from "../src/protocol/mobile-room-details";
import {Choices, QueryField, MessageSearch} from "./src/search-controls";
import {beginRoomVisit, matchesQuery, memberLabels, inRoomFilter, inboxNotices, isSendShortcut, type RoomFilter, type InboxFilter} from "../src/protocol/mobile-navigation";
import type {InboxReceipt} from "../src/protocol/inbox";
import { confirmVoice, VoiceConversation } from "./src/voice-conversation";
import { canSubmitMessage, composerLineHeight, composerMaxHeight, DraftQueue, edgeSwipe, incomingCount, insertMention, matchesSentDraft, memberQuery } from "./src/chat-interaction";
import {ActiveConversationWork,MobileReferencePicker,MobileWorkInput} from "./src/conversation-work";
import {messageAnchors,type MessageAnchor} from "../src/protocol/message-reference";
import {AssistantDailyPanel} from "./src/assistant-daily";
import {ArtifactReviewActions,GroupPanel,MemberPanel,PluginCommandsPanel,PluginsPanel,RoutinesPanel,WorkDetailPanel,MailCapabilityPanel,WorkListPanel} from "./src/conversation-tools";
import {memberPresets} from "../src/protocol/member-presets";
import {isSessionAgentSource} from "../src/session-agent-sources";
import {isPluginCommand} from "../src/protocol/plugins";
import { ArtifactDiff } from "./src/artifact-diff";
import { MobileStatusBoard } from "./src/status-board";
import { PublishedBrief } from "./src/published-brief";
import { PeerExchangesPanel } from "./src/peer-exchanges";
import { MobileAvatar, MobileGroupPortrait } from "./src/avatar";
import { TouchButton, TouchMotion } from "./src/touch";
import { MobileGroupActivity } from "./src/group-activity";
import { attentionMessageExcerpt } from "../src/protocol/assistant-daily-card";
import { readMobileAsset } from "./src/offline-asset";
import { discardDraftPhoto, DraftPhoto, makeDraftThumbnail, retirePhotos, type ReadingPhoto } from "./src/draft-photo";
import { draftPhotoKey, draftPhotoType, pickedPhotoName } from "../src/protocol/mobile-draft-photo";
import { assetIndexKey, messagePhotoPreview, recentArtifactRooms, type ArtifactRow, type AssetTarget, type AssetOptions, type AssetPreview } from "../src/protocol/mobile-offline-asset";
import { attentionDeadline } from "../src/protocol/attention-order";
import type { ArtifactReviewView } from "../src/protocol/artifact-review";
import React, {
  memo,
  useMemo,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  AppState,
  BackHandler,
  Keyboard,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Linking,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useColorScheme,
  useWindowDimensions,
  type NativeScrollEvent,
} from "react-native";
import {
  SafeAreaProvider,
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as Crypto from "expo-crypto";
import { StatusBar } from "expo-status-bar";
import * as ImagePicker from "expo-image-picker";
import * as DocumentPicker from "expo-document-picker";
import * as Clipboard from "expo-clipboard";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import * as Network from "expo-network";
import Markdown from "react-native-markdown-display";
import { WebView } from "react-native-webview";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronRight,
  FileText,
  FolderOpen,
  ImageOff,
  ImagePlus,
  Monitor,
  Mic,
  MoreHorizontal,
  Search,
  Settings,
  Sparkles,
  Inbox,
  MessageCircle,
  Paperclip,
  Plus,
  QrCode,
  Quote,
  Radar,
  RefreshCw,
  Smartphone,
  X,
  Zap,
  ZapOff,
} from "lucide-react-native";
import { Buffer } from "buffer";
import { GlassSurface, GlassGroup } from "./src/glass";
import licenseNotices from "./third-party-notices.json";
import {
  MobileConnection,
  pairingComputer,
  parseInvitation,
  type Computer,
} from "./src/transport";
import {
  deviceIdentity,
  hasRevokeNotice,
  saveRevokeNotice,
  pruneRoomViews,
  computers,
  saveComputer,
  selectComputer,
  forgetComputer,
  readCache,
  writeCache,
  savePending,
  pending,
  clearPending,
  settlePending,
  clearReadCache,
  clearRoomContent,
  pruneAssetCache,
} from "./src/storage";
import {
  attachmentMessageView,
  messageDisplayText,
} from "../src/protocol/message-attachments";
import {
  botMentionMembers,
  type MentionMember,
  rebaseMentions,
  selectedMentions,
  type MentionToken,
} from "../src/protocol/mentions";
import {
  mergeMessages,
  visibleRooms,
} from "../src/protocol/mobile-message-cache";
import {
  mobileDirectoryPlaceholder,
  mobileFilesPlaceholder,
  mobileHistoryPlaceholder,
  restoreMobileOverview,
} from "../src/protocol/mobile-local-cache";
import {
  mobileGroupMemberIds,
  directoryNotice,
  mobileOverviewSections,
  mobileOverviewVersions,
  mobileReconnectDue,
  mobileReconnectLimit,
  mobileReadSchedule,
  mobileRetryDelay,
  mobileRecentMessages,
  reconcileMobileRoom,
  type MobileOverview,
  type MobileOverviewSection,
  mobileHistoryBefore,
  mobileRoomReadCursor,
  type MobileRoomView,
} from "../src/protocol/mobile-sync";
import { readMobileRoomWindow, type MobileRoomWindow } from "../src/protocol/mobile-room-window";
import { latestMobileInbox } from "../src/protocol/mobile-inbox";
import {
  canRetryWithOriginalId, isAttachmentEdit, isCreationOperation, isMessageOperation, isWorkspaceChange, missingDecisionState, mobileWorkPrompt,
  checkDraftUploads, confirmApprovalNotGranted, reconcileDraftUploads, stageNotice, uploadIssue, type DraftUpload,
  pendingApprovalSummary, pendingDecision, pendingReference, pendingSummary, pendingTitle, receiptText,
  retryDescription, type PendingOperation,
} from "../src/protocol/mobile-receipt";
import { attentionJobIds, type WorkAttention } from "../src/protocol/conversation-work";
import { messageLengthError } from "../src/protocol/message-limits";
import { MailApprovalFront } from "./src/mail-approval-front";
import { annotateApprovalText, approvalInvisibleWarning, hasApprovalControl } from "../src/protocol/approval-invisible-chars";
import { mobileApprovalCard } from "../src/protocol/mobile-approval-card";
import { approvalCommand, approvalReference } from "../src/protocol/tool-approval-summary";
import { imessageApprovalFront } from "../src/protocol/imessage-approval";
import { approvalChangeText,approvalReceiptSummary,applicationApprovalLabel,fileOperationLabel,mixedInspectionWarning,toolApprovalSummary } from "../src/protocol/tool-approval-summary";
import { mobileRecoveryNotice, workInterruption } from "../src/protocol/work-recovery-view";
import { currentModelFailure, modelFailureMessage } from "../src/protocol/model-failure-notice";
import {
  acceptPairing,
  mobileDeviceLabel,
  mobilePairClaimMaterial,
  mobilePairConfirmation,
  mobilePairConfirmationCode,
} from "../src/protocol/mobile-pairing";
import { ResponseBarrier, applyPhoneAuthority } from "../src/protocol/mobile-authority";
import {
  MobileWriteGate,
  MobileWriteRefused,
  errorAfterMobileReconnect,
  isMobileWrite,
  mobileActionDisabled,
  needsMobileReceipt,
  performMobileCall,
} from "../src/protocol/mobile-write-entry";
const uid = () => Crypto.randomUUID().replace(/-/g, "");
type GroupPortraits = Record<string, { ids?: string[]; revision?: number; checkedAt: number }>;
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const fileSizeMessage = "单个文件最多 4 MB，请压缩或拆分后再添加。";
const names: Record<string, string> = {
  recovery_unavailable: "原工作状态已变化，请刷新工作记录后重试。",
  recovery_in_progress: "当前会话还有工作进行中，完成后可从原工作详情继续。",
  recovery_waiting_stop: "电脑正在核对原执行结果，请稍后再试。",
  recovery_superseded: "已有更新的工作。确认过期的任务可从原工作详情继续。",
  tool_approval_expired: "确认已过期。可从原工作详情继续，需要权限时会重新申请。",
  invalid_file_name: "文件名为空或过长，请将文件名缩短到 256 个字符以内。",
  library_file_type_unsupported: "暂不支持这种文件。请选择图片、PDF、Office 文档或文本文件。",
  library_file_too_large: fileSizeMessage,
  library_import_invalid: "未能读取文件，请重新选择不超过 4 MB 的文件。",
  attachment_limit: "暂存空间不足。每个会话最多 4 份，请先移除不用的附件或检查电脑草稿。",
  attachment_invalid: "附件信息不完整，请移除后重新选择。",
  attachment_id_conflict: "附件或消息已变化，请在原会话核对发送记录。",
  attachment_send_busy: "电脑正在处理这条消息，请稍后核对发送结果。",
  attachment_duplicate: "有重复的附件，请移除重复项后再发送。",
  attachment_changed: "附件内容已变化，请核对后重新选择。",
  attachment_not_found: "未找到这份附件，请核对原会话或重新选择。",
  attachment_not_ready: "有附件尚未就绪或已失效。请核对草稿，移除失效的附件后再发送。",
  attachment_already_used: "附件已用于发送，请先到原会话核对消息。",
  attachment_storage_invalid: "无法在电脑上暂存附件，请检查电脑的存储权限。",
  attachment_delivery_unknown: "附件消息的发送结果待核对，请勿重复发送。",
  attachment_registration_unknown: "附件的登记结果待核对，请先查看原会话。",
  routing_response_invalid: "未能选定处理成员。请核对成员后继续原工作，后续消息已保留。",
  host_restarted_result_unknown: "电脑已重启，执行结果尚未确认。请先查看工作记录，避免重复操作。",
  group_dependency_failed: "前一阶段未完成。请先在工作详情中核对受阻的步骤。",
  sidebar_changed: "会话已更新，请核对最新状态后重试。",
  model_authentication_failed:
    "模型凭据无效或无访问权限，请在电脑的模型设置中检查。",
  model_quota_exhausted: "模型额度不足或受到限流，请在电脑检查模型服务。",
  generated_file_not_found: "这份产物暂不可用，请确认连接的是生成它的电脑。",
  generated_file_receipt_changed: "产物记录已变化，请在电脑核对。",
  upstream_rejected: "后台服务未能完成这次操作。",
  upstream_operation_unknown: "发送结果待核对，请先查看会话。",
  mobile_auth_required: "手机连接已失效，请重新配对",
  mobile_device_revoked: "手机权限已被撤销",
  mobile_operation_unknown: "结果待核对，请勿重复发送",
  mobile_method_forbidden: "请更新配对电脑上的 KTeam",
  invalid_text: "电脑无法接收这段文字。请检查消息长度或更新电脑端，草稿已保留。",
  invalid_body: "消息未获受理，请检查正文内容和长度，草稿已保留。",
  review_delivery_changed:"任务已更新，请核对最新交付。",
  review_delivery_unavailable:"交付凭据暂未核实，请在电脑核对原任务。",
  mobile_review_not_granted:"这台设备未获任务验收权限，请在电脑上验收。",
  mobile_approval_scope_forbidden: "请在电脑上修改长期授权",
  mobile_approval_not_granted: "这台设备未获审批权限，请在电脑上处理。",
  team_scope_changed: "会话访问状态已变化。请从团队列表重新打开会话，核对原操作。",
  "会话已锁定": "会话已锁定。请确认电脑授权，再从团队列表打开会话核对结果。",
  conversation_advanced: "会话有新消息，请刷新后再查看。",
  generated_file_changed: "文件已变化，请在电脑核对",
};
function safeHTML(content: string) {
  return (
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">" +
    content
  );
}
const MessageRow = memo(function MessageRow({
  message: m,
  work,
  author,
  colors,
  onActions,
  mark,
  highlighted,
  onFile: viewFile,
  onWork,
  onReference,
  quote,
  onQuoted,
  onBrief,
  onCalendarDraft,
  onAnswerOrigin,
  directReceipt,
  onStarter,
  assistant,
  readAsset,
  onAsset,
  offline,
}: any) {

  const job = work?.jobs?.find((j: any) =>
      j.results?.some((r: any) => r.messageId === m.messageId) ||
      m.sender.kind==="user"&&j.originId===m.messageId,
    ),
    receipts = (job?.generatedFiles ?? []).filter(
      (f: any) => f.botId === m.sender.logicalAgentId,
    );
  const brief = m.assistantDailyCard?.brief;
  const human = m.sender.kind === "user";
  const authorName = human ? "我" : (author?.name?.replace(/ · KTeam .+$/, "") ?? (assistant ? "小K助理" : "成员"));
  const content = messageDisplayText(m);
  const actions = () => onActions(m,job?.id);
  const plain = /^[^\n`*_#\[\]<>]*$/.test(content) && !/https?:\/\//i.test(content);
  const briefLines = brief ? [
    ...brief.attention.slice(0, 2).map((item: any) => [item.title, attentionMessageExcerpt(item)].filter(Boolean).join("：")),
    ...brief.agenda.slice(0, 2).map((item: any) => `${item.start} ${item.title}`),
    ...brief.notes.slice(0, 1).map((item: any) => item.title),
  ].filter(Boolean).slice(0, 3) : [];
  return (
    <View style={[s.messageRow, human && s.userMessageRow]}>
      <TouchButton accessibilityRole="button" accessibilityLabel={authorName+"的消息操作"}
        accessibilityHint="回复、复制或查看工作" onPress={actions} hitSlop={{left:5,right:5}}
        style={{minHeight:44,alignItems:"center"}}>
        <MobileAvatar {...author} id={m.sender.logicalAgentId} name={authorName} human={human}
          isAssistant={author?.isAssistant ?? (assistant && !human)} size={34} background={colors.user} color={colors.green} />
        <MoreHorizontal size={16} color={colors.muted}/>
      </TouchButton>
      <View style={[s.messageColumn, human && s.userMessageColumn]}>
        <View
          style={[
            s.message,
            (!plain || !!brief) && s.richMessage,
            {
              backgroundColor:
                human ? colors.user : colors.panel,
              borderColor: highlighted ? colors.green : colors.line,
            },
          ]}
        >
          {!human && (
            <Text style={[s.caption, { color: colors.muted, marginBottom: 5 }]}>
              {authorName}
            </Text>
          )}
          {(mark?.pinned||mark?.reactions?.length>0)&&<TouchButton accessibilityRole="button" accessibilityLabel="查看消息标记"
            onPress={actions} style={{minHeight:44,justifyContent:"center"}}>
            <Text style={{color:colors.green,fontSize:15}}>{[mark.pinned?"已置顶":"",...mark.reactions].filter(Boolean).join("  ")}</Text>
          </TouchButton>}
          {m.replyToMessageId && (human || !assistant) && <TouchButton accessibilityRole="button"
            accessibilityLabel="查看回复原文" onPress={()=>onQuoted(m.replyToMessageId)}
            style={{minHeight:44,justifyContent:"center",borderLeftWidth:3,borderColor:colors.green,paddingLeft:9,marginBottom:7}}>
            <Text numberOfLines={2} style={{color:colors.muted,fontSize:14,lineHeight:20}}>回复 · {quote||"查看原消息"}</Text>
          </TouchButton>}
          <Pressable onLongPress={actions}>
            {brief ? (
              <View style={s.briefSummary}>
                <Text accessibilityRole="header" style={[s.title, { color: colors.text }]}>{brief.title}</Text>
                {briefLines.map((line, index) => (
                  <Text key={index} numberOfLines={2} style={{ color: colors.muted, lineHeight: 21 }}>{line}</Text>
                ))}
              </View>
            ) : plain ? (
              <Text
                selectable
                style={{ color: colors.text, fontSize: 15, lineHeight: 23 }}
              >
                {content}
              </Text>
            ) : (
              <Markdown
                style={{
                  textgroup: { minWidth: 0, maxWidth: "100%", flexShrink: 1 },
                  body: {
                    color: colors.text,
                    fontSize: 15,
                    lineHeight: 23,
                  },
                  heading1: { fontSize: 22, lineHeight: 31, fontWeight: "600", marginBottom: 5 },
                  heading2: { fontSize: 19, lineHeight: 27, fontWeight: "600", marginBottom: 4 },
                  heading3: { fontSize: 17, lineHeight: 24, fontWeight: "600", marginBottom: 4 },
                  heading4: { fontSize: 15, lineHeight: 23, fontWeight: "600" },
                  heading5: { fontSize: 15, lineHeight: 23, fontWeight: "600" },
                  heading6: { fontSize: 15, lineHeight: 23, fontWeight: "600" },
                  link: { color: colors.green },
                  code_inline: {
                    backgroundColor: colors.user,
                    color: colors.text,
                  },
                  fence: {
                    backgroundColor: colors.user,
                    color: colors.text,
                  },
                  table: { borderColor: colors.line, width: "100%" },
                  tr: { borderColor: colors.line, alignItems: "stretch" },
                  th: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 },
                  td: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 },
                }}
                onLinkPress={(url) => {
                  let filename = "";
                  try {
                    filename = decodeURIComponent(url).split("/").pop() ?? "";
                  } catch {}
                  const found = receipts.filter(
                    (f: any) => (f.file?.name ?? f.name) === filename,
                  );
                  if (found.length === 1) void viewFile(found[0], receipts);
                  else if (/^https?:\/\//i.test(url)) void Linking.openURL(url);
                  return false;
                }}
              >
                {content}
              </Markdown>
            )}
          </Pressable>
          {directReceipt && <Text accessibilityLiveRegion="polite" style={[s.caption, { color: colors.muted, marginTop: 6 }]}>
            {directReceipt}
          </Text>}
          {onStarter && m.introductionSuggestions?.map((starter: string) => (
            <TouchButton key={starter} accessibilityRole="button" onPress={() => onStarter(starter)}
              style={[s.button, { borderColor: colors.line, alignSelf: "flex-start", marginTop: 8 }]}>
              <Text style={{ color: colors.green }}>{starter}</Text>
            </TouchButton>
          ))}
          {m.assistantDailyCard?.brief && <TouchButton accessibilityRole="button" onPress={() => onBrief(m)}
            style={[s.button, { borderColor: colors.line, alignSelf: "flex-start", marginTop: 8 }]}>
            <Text style={{ color: colors.green }}>查看简报与回复</Text>
          </TouchButton>}
          {m.assistantDailyCard?.calendarCheckDraft && <TouchButton accessibilityRole="button" onPress={() => onCalendarDraft(m)}
            style={[s.button, { borderColor: colors.line, alignSelf: "flex-start", marginTop: 8 }]}>
            <Text style={{ color: colors.green }}>核对日程</Text>
          </TouchButton>}
          {m.sender.kind === "user" && work?.answerReceipts?.filter((item: any) => item.answerMessageId === m.messageId)
            .map((item: any) => <TouchButton key={item.jobId} accessibilityRole="button" onPress={() => onAnswerOrigin(item)}
              style={[s.button, { borderColor: colors.line, alignSelf: "flex-start", marginTop: 8 }]}>
              <Text style={{ color: colors.green }}>回答已收到 · {item.status} · 查看原工作</Text>
            </TouchButton>)}
          {attachmentMessageView(m)?.attachments.map((file, index) => (
            <Attachment
              key={file.fileId}
              position={index + 1}
              message={m}
              file={file}
              readAsset={readAsset}
              onOpen={onAsset}
              offline={offline}
              colors={colors}
            />
          ))}
          {m.sender.kind==="user"&&messageAnchors(messageDisplayText(m)).map((anchor,index)=><TouchButton key={index} accessibilityRole="button" onPress={()=>onReference(m.roomId,anchor)} style={{paddingVertical:6}}>
            <Text style={{color:colors.green}}>打开引用原消息</Text>
          </TouchButton>)}
          {(job?.groupPlanAvailable||job?.workEvidenceAvailable||job?.peerReviewVersion||job?.dispatchEvidence)&&(
            <TouchButton accessibilityRole="button" style={[s.button,{borderColor:colors.line,alignSelf:"flex-start",marginTop:8}]}
              onPress={()=>onWork(m.roomId,job.id)}>
              <Text style={{color:colors.green}}>{job.groupPlanAvailable?"群计划":job.peerReviewVersion?"复核记录":job.workEvidenceAvailable?"本轮变更与检查":"触发依据"}</Text>
            </TouchButton>
          )}
          {receipts.map((f: any) => (
            <TouchButton
              key={f.id}
              onPress={() => void viewFile(f, receipts)}
              style={[
                s.artifactCard,
                {
                  borderColor: colors.line,
                  backgroundColor: colors.bg,
                },
              ]}
            >
              <FileText size={25} strokeWidth={1.6} color={colors.green} />
              <View style={{ flex: 1 }}>
                <Text
                  numberOfLines={2}
                  style={{
                    color: colors.text,
                    fontWeight: "500",
                    fontSize: 14,
                  }}
                >
                  {f.file?.name ?? f.name}
                </Text>
                <Text style={[s.caption, { color: colors.muted, marginTop: 3 }]}>
                  轻点在应用内查看
                </Text>
              </View>
              <ChevronRight size={15} color={colors.muted} />
            </TouchButton>
          ))}
        </View>
      </View>
    </View>
  );
});
function useEdgeBack(onBack?: () => void) {
  const back = useRef(onBack);
  back.current = onBack;
  return useMemo(() => {
    let singleTouch = false;
    let startX = 0, startY = 0;
    return PanResponder.create({
      onStartShouldSetPanResponderCapture: ({ nativeEvent }, gesture) => {
        singleTouch = gesture.numberActiveTouches === 1;
        startX = nativeEvent.pageX;
        startY = nativeEvent.pageY;
        return false;
      },
      onMoveShouldSetPanResponderCapture: ({ nativeEvent }, gesture) => {
        const dx = nativeEvent.pageX - startX, dy = nativeEvent.pageY - startY;
        if (Math.abs(dy) >= 10 && Math.abs(dy) >= Math.abs(dx)) singleTouch = false;
        return !!back.current && singleTouch && edgeSwipe(startX, dx, dy, gesture.numberActiveTouches);
      },
      onPanResponderStart: (_, gesture) => { if (gesture.numberActiveTouches > 1) singleTouch = false; },
      onPanResponderRelease: ({ nativeEvent }) => {
        const dx = nativeEvent.pageX - startX, dy = nativeEvent.pageY - startY;
        if (singleTouch && dx >= 48 && edgeSwipe(startX, dx, dy, 1)) back.current?.();
      },
    }).panHandlers;
  }, []);
}

const roomTitle = (target: { kind: string; title: string }) => target.kind === "assistant" ? "小K助理" : target.title;

function AppBody() {
  const insets = useSafeAreaInsets();
  const { width, height, fontScale } = useWindowDimensions();
  const [foreground, setForeground] = useState(AppState.currentState === "active" || AppState.currentState == null);
  const [motionAllowed, setMotionAllowed] = useState(false);
  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(reduce => { if (mounted) setMotionAllowed(!reduce); });
    const listener = AccessibilityInfo.addEventListener("reduceMotionChanged", reduce => setMotionAllowed(!reduce));
    return () => { mounted = false; listener.remove(); };
  }, []);
  const dark = useColorScheme() === "dark",
    colors = useMemo(
      () => ({
        bg: dark ? "#141c1c" : "#f5f8f7",
        panel: dark ? "#202b2b" : "#ffffff",
        text: dark ? "#ecf6f3" : "#20312e",
        muted: dark ? "#afc3be" : "#5c6e69",
        line: dark ? "#364644" : "#e2eae7",
        green: dark ? "#81dfc5" : "#107462",
        user: dark ? "#23443e" : "#dff2ec",
      }),
      [dark],
    );
  const {show:showDialog, dismiss:dismissDialog, view:dialogView} = useActionDialog(colors);
  const [saved, setSaved] = useState<Computer[]>([]),
    [computer, setComputer] = useState<Computer>(),
    [tab, setTab] = useState("会话"),
    [rooms, setRooms] = useState<any[]>([]),
    [bots, setBots] = useState<any[]>([]),
    [room, setRoom] = useState<any>(),
    [messages, setMessages] = useState<any[]>([]),
    [work, setWork] = useState<any>(),
    [inbox, setInbox] = useState<any>(),
    [files, setFiles] = useState<any[]>([]),
    [text, restoreText] = useState(""),
    [editVersion, setEditVersion] = useState(0),
    [loadedDraft, setLoadedDraft] = useState<string>(),
    [tokens, setTokens] = useState<MentionToken[]>([]),
    [queryText, setQueryText] = useState(""),
    [directoryFilter, setDirectoryFilter] = useState<RoomFilter>("全部"),
    [inboxFilter, setInboxFilter] = useState<InboxFilter>("全部"),
    [fileQuery, setFileQuery] = useState(""),
    [roomMembers, setRoomMembers] = useState<any[]>([]),
    [skills, setSkills] = useState<any[]>([]),
    [error, setError] = useState(""),
    [status, setStatus] = useState("未连接"),
    [busy, setBusy] = useState(false),
    [sendFeedback, setSendFeedback] = useState<{
      credentialId: string;
      roomId: string;
      messageId: string;
      phase: "sending" | "sent";
    }>(),
    [offline, setOffline] = useState(false),
    [overviewReady, setOverviewReady] = useState(false),
    [roomCacheReady, setRoomCacheReady] = useState(false),
    [filesReady, setFilesReady] = useState(false),
    [connecting, setConnecting] = useState(false),
    [scan, setScan] = useState(false),
    [scanError, setScanError] = useState(""),
    [torch, setTorch] = useState(false),
    [pairingName, setPairingName] = useState("电脑"),
    [pairingPhase, setPairingPhase] = useState("connecting"),
    [pairCode, setPairCode] = useState(""),
    [authorityLock, setAuthorityLock] = useState(false),
    [manualPair, setManualPair] = useState(false),
    [attachmentMenu, setAttachmentMenu] = useState(false),
    [pairLink, setPairLink] = useState(""),
    [pairRetry, setPairRetry] = useState<string>(),
    [pairing, setPairing] = useState(false),
    [uploads, setUploads] = useState<DraftUpload[]>([]),
    [uncertain, setUncertain] = useState<PendingOperation[]>([]),
    [receiptNotice, setReceiptNotice] = useState(""),
    [staleWork, setStaleWork] = useState(false),
    [catchingUp, setCatchingUp] = useState(false),
    [reply, setReply] = useState<any>(),
    [preview, setPreview] = useState<any>(),
    [latest, setLatest] = useState(true),
    [permission, requestPermission] = useCameraPermissions();
  const [groupPortraits, setGroupPortraits] = useState<GroupPortraits>({});
  const [directoryState, setDirectoryState] = useState<"loading" | "ready" | "failed">("loading");
  const [directorySyncedAt, setDirectorySyncedAt] = useState<number>();
  const [inboxFailed, setInboxFailed] = useState(false);
  const [revoked, setRevoked] = useState(false);
  const pairInput = useRef<React.ComponentRef<typeof TextInput>>(null);
  const dismissRevocation = () => {
    setRevoked(false);
    void saveRevokeNotice(false).catch(() => {});
  };
  useEffect(() => {
    let active = true;
    void hasRevokeNotice().then(visible => { if (active && visible) setRevoked(true); }).catch(() => {});
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (manualPair && !pairing && tab === "我") pairInput.current?.focus();
  }, [manualPair, pairing, tab]);
  const botById = useMemo(() => {
    const labels = memberLabels(bots);
    return new Map(bots.map(bot => [bot.id, { ...bot, name: labels.get(bot.id) }]));
  }, [bots]);
  const members = useMemo(() => roomMembers.flatMap((member: any) => {
    if (member.status !== "active" || member.subject?.kind !== "agent") return [];
    const botId = member.subject.logicalAgentId;
    return [{ name: botById.get(botId)?.name ?? "成员", botId }];
  }), [roomMembers, botById]);
  const [attentionSelection, setAttentionSelection] = useState<{id:string; kind:"approval"|"question"}>();
  const [openApprovalDetails,setOpenApprovalDetails] = useState<string>();
  const [attentionRoom, setAttentionRoom] = useState(false);
  const [attentionOrigin, setAttentionOrigin] = useState<string>();
  const [trigger, setTrigger] = useState<MessageAnchor & {label?:string}>();
  const [readingAttention, setReadingAttention] = useState(false);
  const draftKey = computer && room ? JSON.stringify([computer.credentialId, room.roomId]) : undefined;
  const draftReady = !!draftKey && draftKey === loadedDraft;
  const [mentionCursor, setMentionCursor] = useState<{start:number; end:number; place?:boolean}>();
  // Keep this local to the encrypted draft and pending receipt, outside the Host request.
  const setText = useCallback<typeof restoreText>(value => {
    restoreText(value);
    setMentionCursor(undefined);
    setEditVersion(version => version + 1);
  }, []);
  const [draftQueue] = useState(() => new DraftQueue());
  const [voiceRoom, setVoiceRoom] = useState<string>();
  const sending = useRef(false);
  const [readingFrom, setReadingFrom] = useState<number>();
  const composer = useRef<React.ComponentRef<typeof TextInput>>(null);
  const focusQuotedDraft = useRef<{ roomId: string; credentialId: string | undefined } | undefined>(undefined);
  const inboxScroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const inboxOffset = useRef(0);
  const restoreInbox = useRef(false);
  type ToolPanel={kind:"work"|"routines"|"commands"|"daily"|"reference"|"append";roomId:string;jobId?:string;independent?:boolean}|{kind:"plugins"|"member"|"group"|"statusBoard"}|{kind:"mail";roomId:string;botId:string}
    | { kind: "published"; roomId: string; messageId: string }
    | { kind: "search"|"details"; roomId: string }
    | { kind: "message"; roomId:string; messageId:string; jobId?:string }
    | { kind: "peers"; roomId: string; originIds: string[] };
  const [toolPanel,setToolPanel]=useState<ToolPanel>();
  const activePanel=useRef(toolPanel);
  activePanel.current=toolPanel;
  const creating=useRef<{panel:ToolPanel;operationId:string}|undefined>(undefined);
  useEffect(()=>{if(creating.current?.panel!==toolPanel)creating.current=undefined;},[toolPanel]);
  const [messageMarks,setMessageMarks]=useState<MessageMark[]>([]);
  const confirmedMarkVersion = useRef(0);
  useEffect(()=>{setMessageMarks([]);},[room?.roomId,computer?.credentialId]);
  const focusComposerAfterQuote = () => {
    const target = focusQuotedDraft.current;
    focusQuotedDraft.current = undefined;
    if (target && roomRef.current?.roomId === target.roomId && computerRef.current?.credentialId === target.credentialId) {
      composer.current?.focus();
    }
  };
  useEffect(() => {
    if (Platform.OS === "ios" || toolPanel || !focusQuotedDraft.current) return;
    const timer = setTimeout(focusComposerAfterQuote, 350);
    return () => clearTimeout(timer);
  }, [toolPanel]);
  const initialDraft=useRef<{roomId:string;text:string;append?:boolean}|undefined>(undefined);
  const pendingTools=useRef(new Map<string,Promise<any>>());
  const receiptQueries = useRef(new Set<string>());
  const automaticQueries = useRef(new Map<string,string>());
  const deciding = useRef(false);
  useEffect(()=>{setToolPanel(undefined);pendingTools.current.clear();initialDraft.current=undefined;},[computer?.credentialId]);
  const openWork=useCallback((roomId:string,jobId:string)=>setToolPanel({kind:"work",roomId,jobId}),[]);
  const [diff, setDiff] = useState<{view?:ArtifactReviewView; error?:string}>();
  const diffPositions = useRef(new Map<string,{offset:number;expanded:string[]}>());
  const diffRequest = useRef(0);
  const closeDiff = () => {
    diffRequest.current++;
    setDiff(undefined);
  };
  const removeRoomAssets = (c: Computer, roomId: string) => {
    blockedAssetRooms.current.add(roomId);
    note.forget(roomId);
    setToolPanel(panel=>panel && "roomId" in panel && panel.roomId===roomId?undefined:panel);
    setFiles(old => old.filter(file => file.roomId !== roomId));
    if (previewRef.current?.roomId === roomId) {
      previewRequest.current++;
      previewRef.current = undefined;
      setPreview(undefined);
      closeDiff();
    }
    return clearRoomContent(c, roomId).catch(tell);
  };
  const returnToAttention = () => {
    restoreInbox.current = inboxOffset.current > 0;
    setAttentionRoom(false);
    setRoom(undefined);
    setTab("收件箱");
  };
  const closeAttention = () => {
    if (attentionSelection || tab !== "收件箱") restoreInbox.current = inboxOffset.current > 0;
    setAttentionSelection(undefined);
    setAttentionOrigin(undefined);
    setOpenApprovalDetails(undefined);
  };
  const finishAttention = (id:string) => {
    restoreInbox.current = inboxOffset.current > 0;
    setAttentionSelection(current => current?.id === id ? undefined : current);
  };
  const followLatest = useRef(true);
  const followAfterLayout = useRef(true);
  const returnView = useRef<any>(undefined);
  const inboxReturnTab = useRef<"会话" | "产物">("会话");
  const leaveSettings = () => {
    setManualPair(false);
    setPairLink("");
    setPairRetry(undefined);
    if (manualPair) setError("");
    const back = returnView.current;
    returnView.current = undefined;
    setTab(back?.tab ?? "会话");
    setRoom(back?.room);
  };
  const leaveInbox = () => {
    const origin = attentionOrigin && rooms.find(row => row.roomId === attentionOrigin);
    if (origin) { closeAttention(); openRoom(origin, selectedReceipt); }
    else if (attentionSelection) closeAttention();
    else setTab(inboxReturnTab.current);
  };
  const previewRequest = useRef(0);
  const filesRequest = useRef(0);
  const previewRef = useRef<any>(undefined);
  previewRef.current = preview;
  const assetIndexes = useRef(new Map<string, Promise<ArtifactRow[]>>());
  const blockedAssetRooms = useRef(new Set<string>());
  const viewability = useRef({
    itemVisiblePercentThreshold: 100,
    minimumViewTime: 1000,
  }).current;
  const visit = useRef<ReturnType<typeof beginRoomVisit> | undefined>(undefined);
  const [visibleTail, setVisibleTail] = useState<string>();
  const [verifiedTail, setVerifiedTail] = useState<string>();
  const olderLoading = useRef(false);
  const olderError = useRef(false);
  const historyDrag = useRef(false);
  const earlierBoundary = useRef<number | undefined>(undefined);
  const roomHistoryChecked = useRef(false);
  const transcriptThrough = useRef(0);
  const [earlier, setEarlier] = useState<number>();
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [earlierFailed, setEarlierFailed] = useState(false);
  const [historyState, setHistoryState] = useState<"loading" | "ready" | "failed">("loading");
  const updateEarlier = useCallback((before: number | undefined) => {
    if (earlierBoundary.current !== before) {
      olderError.current = false;
      setEarlierFailed(false);
    }
    earlierBoundary.current = before;
    setEarlier(before);
  }, []);
  const connection = useRef<MobileConnection | undefined>(undefined),
    generation = useRef(0),
    roomRef = useRef<any>(undefined),
    messagesRef = useRef<any[]>([]),
    roomView = useRef<MobileRoomView>({ messages: [] }),
    roomWindow = useRef<MobileRoomWindow | undefined>(undefined),
    roomLoaded = useRef<Promise<void>>(Promise.resolve()),
    overview = useRef<MobileOverview>({}),
    groupRosters = useRef<GroupPortraits>({}),
    overviewLoaded = useRef<Promise<void>>(Promise.resolve()),
    inboxRef = useRef<any>(undefined),
    active = useRef(AppState.currentState === "active" || AppState.currentState == null),
    refreshing = useRef<{ transport: MobileConnection; generation: number; task: Promise<void> } | undefined>(undefined),
    overviewRefreshing = useRef<{ transport: MobileConnection; task: Promise<void> } | undefined>(undefined),
    nextSync = useRef(0),
    watchUntil = useRef({reply:0, decision:0}),
    watchingUnread = useRef(false),
    refreshRoster = useRef(true),
    lastOverviewRead = useRef(0),
    lastInboxRead = useRef(0),
    lastOverviewCached = useRef(0),
    lastRoomCached = useRef(0),
    reconnectFailures = useRef(0),
    reconnectAfter = useRef(0),
    connectionCycle = useRef(0),
    suspendedReconnect = useRef(false),
    verifyConnection = useRef(false),
    legacyOverview = useRef(false),
    networkSignature = useRef<string | undefined>(undefined),
    networkAvailable = useRef<boolean | undefined>(undefined),
    list = useRef<FlatList>(null),
    pairGeneration = useRef(0),
    pairingActive = useRef(false),
    pairConfirmed = useRef(false),
    heldPair = useRef<any>(null),
    computerRef = useRef<any>(undefined),
    writeBarrier = useRef(new ResponseBarrier()),
    writeGate = useRef(new MobileWriteGate()),
    pairingConnection = useRef<MobileConnection | undefined>(undefined),
    scanConsumed = useRef(false),
    pairingCandidate = useRef<Computer | undefined>(undefined),
    pairAction = useRef<(link: string) => void>(() => {}),
    commitPair = useRef<(value: any) => Promise<boolean>>(async () => false);
  const cancelPair = () => {
    pairGeneration.current++;
    pairingConnection.current?.close();
    pairingConnection.current = undefined;
    pairingActive.current = false;
    setPairRetry(undefined);
    setPairing(false);
  };
  roomRef.current = room;
  watchingUnread.current = tab === "会话" && !room && directoryFilter === "未读" && !toolPanel && !pairing && !scan;
  messagesRef.current = messages;
  computerRef.current = computer;
  const roomCacheGuard=useCallback((target:Computer,roomId:string)=>{
    const token=writeBarrier.current.token();
    return ()=>computerRef.current?.secret===target.secret && writeBarrier.current.accepts(token) &&
      !blockedAssetRooms.current.has(roomId);
  },[]);
  const note=useNoteDraft(computer,room?.roomId,roomCacheGuard);
  const settleNote=note.settle;
  useEffect(()=>{
    if(toolPanel?.kind!=="details")void note.flush();
  },[toolPanel?.kind]);
  const writesLocked = authorityLock || computer?.authorityLocked === true;
  if (writesLocked !== writeGate.current.locked) {
    if (writesLocked) writeGate.current.lock();
    else writeGate.current.unlock();
  }
  const applyAuthority = (event: any) => {
    const current = computerRef.current;
    if (!current) return;
    const reduced = applyPhoneAuthority(
      { computer: current, locked: current.authorityLocked === true },
      event,
      writeBarrier.current,
      () => {
        computerRef.current = undefined;
        previewRequest.current++;
        setPreview(undefined);
        closeDiff();
        setAuthorityLock(false);
        setComputer(undefined);
        setMessages([]);
        setWork(undefined);
        setInbox(undefined);
        setFiles([]);
        setRooms([]);
        setRoom(undefined);
        setRevoked(true);
        void saveRevokeNotice(true).catch(() => {});
        setSaved(rows => rows.filter(c => c.installationId !== current.installationId));
        setTab("会话");
        setQueryText("");
        returnView.current = undefined;
        setStatus("这部手机的连接已撤销");
        void forgetComputer(current).then(computers).then(setSaved).catch(() => {});
      },
    );
    if (reduced.effect === "wipe") {
      writeGate.current.lock();
      return;
    }
    if (reduced.effect === "lock") {
      writeGate.current.lock();
      const locked = { ...current, authorityLocked: true };
      computerRef.current = locked;
      setComputer(locked);
      setAuthorityLock(true);
      if (event.code === 4403) setStatus("连接已失效");
      void saveComputer(locked);
      return;
    }
    const permissionChanged = event.type === "ready" && reduced.epoch != null &&
      (typeof event.allowApprovals === "boolean" && current.allowApprovals !== event.allowApprovals ||
       typeof event.allowTaskReview === "boolean" && current.allowTaskReview !== event.allowTaskReview);
    if (reduced.effect === "unlock" || permissionChanged) {
      writeGate.current.unlock();
      const open = {
        ...current,
        authorityLocked: false,
        ...(typeof event.allowApprovals === "boolean" ? { allowApprovals: event.allowApprovals } : {}),
        ...(typeof event.allowTaskReview === "boolean" ? { allowTaskReview: event.allowTaskReview } : {}),
        ...(reduced.epoch != null ? { epoch: reduced.epoch } : {}),
      };
      computerRef.current = open;
      setComputer(open);
      setAuthorityLock(false);
      void saveComputer(open);
    }
  };
  const call = useCallback(
    async (method: string, input: any = {}, timeoutMs?: number) => {
      const transport = connection.current;
      if (!transport) throw Error("请先连接电脑");
      if (!transport.isReady) {
        if (isMobileWrite(method)) throw new MobileWriteRefused(false);
        throw Error("电脑暂未连接");
      }
      const requestedGeneration = generation.current;
      const requestedCycle = connectionCycle.current;
      let result: any;
      try {
        result = await performMobileCall({
          gate: writeGate.current,
          barrier: writeBarrier.current,
          method,
          payload: input,
          sameComputer: transport.computer.credentialId === computerRef.current?.credentialId,
          transport: {
            get isReady() { return transport.isReady; },
            connect: () => transport.connect(),
            call: (name, payload) => transport.call(name, payload, timeoutMs),
          },
        });
      } catch (e) {
        const code = errorText(e);
        if (connection.current === transport && typeof input.roomId === "string" &&
          ["artifacts.list", "artifacts.preview", "attachments.preview", "attachments.status", "group.members", "rooms.details", "messages.search", "messages.organize", "notes.save", "notes.history", "tasks.review"].includes(method) &&
          ["team_scope_changed", "conversation_not_managed", "room_not_found", "room_member_required"].includes(code)) {
          const roomId = input.roomId;
          const remaining = (rows: any[]) => rows.filter(row => row.roomId !== roomId);
          const cachedRooms = overview.current.rooms;
          if (cachedRooms) overview.current = { ...overview.current, rooms: { value: remaining(cachedRooms.value) } };
          setRooms(remaining);
          if (roomRef.current?.roomId === roomId) {
            generation.current++;
            setRoom(undefined);
          }
          refreshRoster.current = true;
          nextSync.current = 0;
          const token = writeBarrier.current.token();
          await removeRoomAssets(transport.computer, roomId);
          await writeCache(transport.computer, "overview", overview.current,
            () => connection.current === transport && writeBarrier.current.accepts(token)).catch(() => {});
          throw e;
        }
        if (
          connection.current === transport &&
          (!["messages.page", "conversations.updates"].includes(method) ||
            requestedGeneration === generation.current && requestedCycle === connectionCycle.current) &&
          [
            "team_scope_changed",
            "conversation_not_managed",
            "skill_room_denied",
          ].includes(code)
        ) {
          generation.current++;
          writeBarrier.current.trip();
          if (code === "team_scope_changed") setError(names.team_scope_changed);
          overview.current = {};
          inboxRef.current = undefined;
          roomView.current = { messages: [] };
          roomWindow.current = undefined;
          messagesRef.current = [];
          lastOverviewRead.current = 0;
          nextSync.current = 0;
          setMessages([]);
          setWork(undefined);
          previewRequest.current++;
          setPreview(undefined);
          setToolPanel(undefined);
          closeDiff();
          diffPositions.current.clear();
          setAttentionSelection(undefined);
          setAttentionRoom(false);
          setInbox(undefined);
          setDirectoryState("loading");
          setDirectorySyncedAt(undefined);
          setFiles([]);
          setRooms([]);
          setRoom(undefined);
          setRoomMembers([]);
          await clearReadCache(transport.computer).catch(tell);
        }
        throw e;
      }
      if (connection.current !== transport) throw Error("电脑已切换，请刷新");
      return result;
    },
    [],
  );
  const updateInbox = useCallback((snapshot: any) => {
    const receivedAt = Date.now();
    const next = { ...snapshot, receivedAt };
    if (latestMobileInbox(inboxRef.current, next) !== next) return false;
    inboxRef.current = next;
    setInbox(next);
    return true;
  }, []);
  const assetScope = useCallback((roomId: string) => {
    const transport = connection.current;
    const c = transport?.computer ?? computerRef.current;
    if (!c || blockedAssetRooms.current.has(roomId)) throw Error("当前无法访问此会话");
    const token = writeBarrier.current.token();
    const current = () => computerRef.current?.credentialId === c.credentialId &&
      writeBarrier.current.accepts(token) && !blockedAssetRooms.current.has(roomId) &&
      (!transport || connection.current === transport);
    return { c, current, online: () => !!transport?.isReady && networkAvailable.current !== false };
  }, []);
  const readAsset = useCallback(async (target: AssetTarget, options?: AssetOptions) => {
    const scope = assetScope(target.roomId);
    return readMobileAsset(scope.c, target, call, scope.current, scope.online, options);
  }, [assetScope, call]);
  const loadArtifactIndex = useCallback(async (roomId: string, localOnly = false) => {
    const { c, current, online } = assetScope(roomId);
    const key = assetIndexKey(roomId);
    if (localOnly || !online()) {
      const cached = await readCache(c, key);
      return current() && Array.isArray(cached) ? cached as ArtifactRow[] : [];
    }
    const scopedKey = c.credentialId + ":" + key;
    const pending = assetIndexes.current.get(scopedKey);
    if (pending) return pending;
    const task = (async () => {
      const response = await call("artifacts.list", { roomId }, 8500);
      if (!current()) return [];
      const items: ArtifactRow[] = response.items;
      await writeCache(c, key, items, current).catch(() => {});
      return current() ? items : [];
    })().finally(() => {
      if (assetIndexes.current.get(scopedKey) === task) assetIndexes.current.delete(scopedKey);
    });
    assetIndexes.current.set(scopedKey, task);
    return task;
  }, [assetScope, call]);
  const pendingRevision = useRef(0);
  const getPending = useCallback(async (c: Computer) => {
    const transport = connection.current;
    if (!transport || transport.computer.secret !== c.secret) return;
    const revision = ++pendingRevision.current;
    try {
      const rows: PendingOperation[] = await pending(c);
      if (connection.current === transport && revision === pendingRevision.current) {
        setUncertain(rows.filter(row => !pendingTools.current.has(row.key)));
      }
    } catch {
      if (connection.current === transport) setError("无法读取本机待核对记录，请先在电脑核对。");
    }
  }, []);
  const mutateTool=useCallback(async(method:string,input:Record<string,unknown>={})=>{
    const current=computerRef.current;
    if(!current)throw Error("请先连接电脑");
    const stamp=writeGate.current.stamp();
    const digest=await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,JSON.stringify([method,input]));
    const key="tool-intent:"+digest;
    const identity=()=>computerRef.current?.secret===current.secret;
    if(!identity())throw Error("电脑已切换，请重试");
    writeGate.current.ensure(stamp,false);
    const running=pendingTools.current.get(key);
    if(running)return running;
    setReceiptNotice("");
    const work=(async()=>{
      const prior=await readCache(current,key);
      const operationId=typeof prior?.operationId==="string"?prior.operationId:uid();
      if(prior?.operationId){
        const receipt=await call("operations.get",{operationId});
        if(!identity())throw Error("电脑已切换，请重试");
        if(receipt.status==="completed"||receipt.status==="rejected"){
          await settlePending(current,key,operationId);
          if(receipt.status==="completed")return receipt.result;
          throw Error(receipt.code??"upstream_rejected");
        }
        if(receipt.status!=="not_received")throw Error("mobile_operation_unknown");
      }
      const creation = method==="members.create" || method==="groups.create";
      const panel=activePanel.current;
      if(creation&&panel?.kind===(method==="groups.create"?"group":"member"))
        creating.current={panel,operationId};
      const creationId = creation ? (method==="members.create" ? "manual-member:" : "manual-group:") +
        await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,
          "mobile-operation:" + current.credentialId + ":" + operationId) : undefined;
      await writeCache(current,key,{operationId,method,createdAt:prior?.createdAt??Date.now(),
        ...(creation?{targetName:input.name??input.title,creationId,input}:{}),
        ...(method==="tasks.review"?{targetName:"任务 "+String(input.taskRef).slice(-8).toUpperCase(),sourceRoomId:input.roomId,input}:{}),
        ...(["notes.save","messages.organize"].includes(method)?{sourceRoomId:input.roomId,input}:{})},identity);
      if(!identity())throw Error("电脑已切换，请重试");
      writeGate.current.ensure(stamp,false);
      try{
        const result=await call(method,{...input,operationId});
        if(identity())await settlePending(current,key,operationId);
        return result;
      }catch(error){
        if(!identity())throw error;
        const receipt=await call("operations.get",{operationId}).catch(()=>undefined);
        if(receipt?.status==="completed"){
          if(identity())await settlePending(current,key,operationId);
          return receipt.result;
        }
        if(receipt?.status==="rejected"){
          if(identity())await settlePending(current,key,operationId);
          throw Error(receipt.code??errorText(error));
        }
        if(receipt?.status==="unknown"||receipt?.status==="executing")throw Error("mobile_operation_unknown");
        throw error;
      }
    })();
    pendingTools.current.set(key,work);
    try{
      const receipt=await work;
      if(method==="notes.save"&&identity())await settleNote(current,input);
      return receipt;
    }finally{
      if(pendingTools.current.get(key)===work)pendingTools.current.delete(key);
      if(identity())await getPending(current);
    }
  },[call,getPending,settleNote]);
  const tell = useCallback((e: unknown) => setError(names[errorText(e)] ?? errorText(e)), []);
  const refresh = useCallback((immediate = true) => {
    const transport = connection.current;
    if (!transport || !active.current || suspendedReconnect.current || !transport.isReady && networkAvailable.current === false)
      return Promise.resolve();
    if (!transport.isReady && !mobileReconnectDue(reconnectFailures.current, reconnectAfter.current, Date.now()))
      return Promise.resolve();
    if (immediate) {
      nextSync.current = 0;
      refreshRoster.current = true;
    }
    const g = generation.current;
    if (refreshing.current?.transport === transport && refreshing.current.generation === g) return refreshing.current.task;
    if (Date.now() < nextSync.current) return Promise.resolve();
    const c = transport.computer;
    const r = roomRef.current;
    const cycle = connectionCycle.current;
    const cacheToken = writeBarrier.current.token();
    const sameScope = () => connection.current === transport && connectionCycle.current === cycle &&
      computerRef.current?.credentialId === c.credentialId && writeBarrier.current.accepts(cacheToken);
    const current = () => sameScope() && generation.current === g && roomRef.current?.roomId === r?.roomId;
    const overviewReady = overviewLoaded.current;
    const roomReady = roomLoaded.current;
    const syncOverview = async (sections: readonly MobileOverviewSection[]) => {
      await overviewReady;
      if (!sameScope()) return;
      let changed: MobileOverview = {};
      if (!legacyOverview.current) {
        try {
          changed = (await call("overview.read", {
            sections,
            versions: mobileOverviewVersions(overview.current),
          }, 12000)).sections;
        } catch (error) {
          if (errorText(error) !== "mobile_method_forbidden" || !sameScope()) throw error;
          legacyOverview.current = true;
        }
      }
      if (legacyOverview.current) {
        const methods = { rooms: "rooms.list", bots: "bots.list", inbox: "inbox.read" };
        const values = await Promise.all(sections.map(section => call(methods[section], {}, 12000)));
        changed = Object.fromEntries(sections.map((section, index) => [
          section, { value: section === "inbox" ? values[index] : values[index][section] },
        ]));
        if (changed.rooms) changed.rooms.value = changed.rooms.value.filter((row: any) => row.status === "active");
      }
      if (!sameScope()) return;
      if (changed.rooms) {
        const rows = changed.rooms.value;
        const activeRoom = roomRef.current;
        const permitted = new Set(rows.map((row: any) => row.roomId));
        for (const previous of overview.current.rooms?.value ?? []) {
          if (!permitted.has(previous.roomId)) void removeRoomAssets(c, previous.roomId);
        }
        for (const id of permitted) blockedAssetRooms.current.delete(id as string);
        setFiles(old => old.filter(file => permitted.has(file.roomId)));
        if (previewRef.current?.roomId && !permitted.has(previewRef.current.roomId)) {
          previewRequest.current++;
          setPreview(undefined);
          closeDiff();
        }
        setRooms(old => JSON.stringify(old) === JSON.stringify(rows) ? old : rows);
        if (activeRoom && !permitted.has(activeRoom.roomId)) {
          generation.current++;
          setRoom(undefined);
          void removeRoomAssets(c, activeRoom.roomId);
          nextSync.current = 0;
        } else if (activeRoom) {
          const remote = rows.find((row: any) => row.roomId === activeRoom.roomId);
          setRoom((selected: any) => selected?.roomId === remote.roomId &&
            JSON.stringify(selected) !== JSON.stringify(remote) ? remote : selected);
        }
      }
      if (changed.bots) {
        const rows = changed.bots.value;
        setBots(old => JSON.stringify(old) === JSON.stringify(rows) ? old : rows);
      }
      if (changed.inbox && !updateInbox(changed.inbox.value)) delete changed.inbox;
      overview.current = { ...overview.current, ...changed };
      if (sections.includes("rooms")) {
        overview.current.directorySyncedAt = Date.now();
        setDirectorySyncedAt(overview.current.directorySyncedAt);
        setDirectoryState("ready");
      }
      if (sections.includes("inbox")) setInboxFailed(false);
      if (inboxRef.current && overview.current.inbox?.value?.attentionCursor !== inboxRef.current.attentionCursor) {
        overview.current.inbox = { value: inboxRef.current };
      }
      if (Object.keys(changed).length || Date.now() - lastOverviewCached.current >= 1800000) {
        await writeCache(c, "overview", overview.current, sameScope).catch(() => {});
        if (sameScope()) lastOverviewCached.current = Date.now();
      }
      if (!sameScope() || !sections.includes("rooms")) return;
      const previous = groupRosters.current;
      const groups = (overview.current.rooms?.value ?? []).filter((row: any) => row.kind === "group");
      const next: GroupPortraits = Object.fromEntries(groups.flatMap((row: any) => {
        const entry = previous[row.roomId];
        return entry && entry.revision===row.revision ? [[row.roomId, entry]] : [];
      }));
      const now = Date.now();
      const due = groups.filter((row: any) => !Array.isArray(row.memberAgentIds) &&
        (next[row.roomId]?.revision !== row.revision || now - (next[row.roomId]?.checkedAt ?? 0) >= 60000))
        .sort((a: any, b: any) => (next[a.roomId]?.checkedAt ?? 0) - (next[b.roomId]?.checkedAt ?? 0) ||
          Number(!!b.pinnedAt) - Number(!!a.pinnedAt));
      await Promise.all(due.slice(0, 2).map(async (row: any) => {
        const result = await call("group.members", { roomId: row.roomId }, 5000).catch(() => undefined);
        if (!sameScope()) return;
        next[row.roomId] = result ? { ids: mobileGroupMemberIds(result.members), revision: row.revision, checkedAt: now } :
          { ...next[row.roomId], revision: row.revision, checkedAt: now - 45000 };
      }));
      if (!sameScope()) return;
      if (!due.length && Object.keys(previous).length === Object.keys(next).length) return;
      groupRosters.current = next;
      setGroupPortraits(next);
      await writeCache(c, "group-rosters", next, sameScope).catch(() => {});
    };
    const syncRoom = async () => {
      if (!r) return;
      await roomReady;
      if (!current()) return;
      const publishMessages = (messages: any[]) => {
        if (messages === messagesRef.current) return;
        followAfterLayout.current = followLatest.current;
        messagesRef.current = messages;
        setMessages(messages);
      };
      const cacheRoom = async (view: MobileRoomView) => {
        await writeCache(c, "room-view:" + r.roomId, { ...view, messages: mobileRecentMessages(view.messages) }, current).catch(() => {});
        if (current()) lastRoomCached.current = Date.now();
      };
      const syncTranscript = async () => {
        const after = transcriptThrough.current || messagesRef.current.at(-1)?.roomSequence || 0;
        const page = await call("messages.page", { roomId: r.roomId, ...(after ? { after } : { tail: true }) }, 8500);
        if (!current()) return false;
        if (!after) {
          updateEarlier(mobileHistoryBefore(page));
          if (!roomHistoryChecked.current && roomView.current.cursor) roomView.current = { ...roomView.current, cursor: undefined };
        }
        transcriptThrough.current = page.toSequence ?? after;
        roomHistoryChecked.current = true;
        setHistoryState("ready");
        setCatchingUp(page.hasMoreAfter === true);
        if (page.hasMoreAfter) nextSync.current = 0;
        const messages = mergeMessages(messagesRef.current, page.messages);
        setVerifiedTail(page.hasMoreAfter ? undefined : messages.at(-1)?.messageId);
        if (messages !== messagesRef.current) {
          const next = { ...roomView.current, messages };
          roomView.current = next;
          publishMessages(messages);
          await cacheRoom(next);
        }
        return true;
      };
      // Open the transcript without waiting for shared state, jobs or task metadata.
      const previewSequence = Number(r.lastMessage?.roomSequence ?? 0);
      const latestSequence = Number(messagesRef.current.at(-1)?.roomSequence ?? 0);
      const readTranscript = (!roomHistoryChecked.current || previewSequence > latestSequence) &&
        await syncTranscript().catch(() => false);
      if (!current()) return;
      const previous = roomView.current;
      const markVersion = confirmedMarkVersion.current;
      const recent = previous.messages.slice(-100);
      const cursor = mobileRoomReadCursor(previous, roomHistoryChecked.current);
      const dailyCardIds = recent.filter(message => message.assistantDailyCard).map(message => message.messageId);
      let v;
      try {
        const result = await readMobileRoomWindow({
          roomId: r.roomId,
          ...(cursor ? { cursor } : {}),
          messageIds: recent.map(m => m.messageId),
          ...(dailyCardIds.length ? { dailyCardIds } : {}),
        }, roomWindow.current, input => call("conversations.updates", input, 12000), () => current() && transport.isReady);
        if (!current()) return;
        // A receipt arrived during this poll. Keep the signed cursor at its
        // last accepted position and read again without replaying the write.
        if (confirmedMarkVersion.current !== markVersion) {
          roomWindow.current = undefined;
          nextSync.current = 0;
          return;
        }
        roomWindow.current = result.window;
        v = result.update;
      } catch (error) {
        if (!current() || !transport.isReady) throw error;
        if (!readTranscript && !await syncTranscript().catch(() => false)) throw error;
        if (current()) setStaleWork(true);
        return;
      }
      if (v.reset || !roomHistoryChecked.current && !previous.messages.length) updateEarlier(mobileHistoryBefore(v.messages));
      const observed = v.messages.toSequence ?? 0;
      transcriptThrough.current = v.reset ? observed : Math.max(transcriptThrough.current, observed);
      roomHistoryChecked.current = true;
      setError(previous => previous === names.team_scope_changed || previous === names["会话已锁定"] ? "" : previous);
      setHistoryState("ready");
      setStaleWork(v.errors?.some((section: { section: string }) => section.section === "work") === true);
      setCatchingUp(v.messages?.hasMoreAfter === true);
      if (v.messages?.hasMoreAfter) nextSync.current = 0;
      const next = reconcileMobileRoom({ ...previous, messages: messagesRef.current }, v);
      roomView.current = next;
      publishMessages(next.messages);
      setVerifiedTail(v.messages?.hasMoreAfter ? undefined : next.messages.at(-1)?.messageId);
      if (next.work !== previous.work) setWork(next.work);
      if (v.reset || !v.errors?.some(section => section.section === "shared"))
        setMessageMarks(current => next.marks ?? (current.length ? [] : current));
      if (next.members !== previous.members) setRoomMembers(next.members ?? []);
      const sinceCached = Date.now() - lastRoomCached.current;
      if (v.reset || next.messages !== previous.messages || next.marks!==previous.marks || next.work !== previous.work || next.members !== previous.members ||
          next.cursor !== previous.cursor && sinceCached >= 120000 || sinceCached >= 1800000) {
        await cacheRoom(next);
      }
    };
    const task = (async () => {
      try {
        if (!transport.isReady) setConnecting(true);
        await transport.connect();
        if (verifyConnection.current) {
          verifyConnection.current = false;
          await transport.checkAlive();
        }
        if (!current()) return;
        const recovered = reconnectFailures.current > 0;
        reconnectFailures.current = 0;
        reconnectAfter.current = 0;
        setConnecting(false);
        setOffline(false);
        setStatus("已连接");
        setError(errorAfterMobileReconnect);
        const now = Date.now();
        // Conversation reads keep live replies responsive. Read the global
        // projections less often, even if the user leaves a conversation open.
        const cadence = mobileReadSchedule(!!r,now,watchUntil.current,watchingUnread.current);
        const rosterDue = refreshRoster.current || recovered || now - lastOverviewRead.current >= cadence.roster;
        const overviewDue = rosterDue || now - lastInboxRead.current >= cadence.inbox;
        nextSync.current = now + cadence.delay;
        let overviewTask = overviewRefreshing.current?.transport === transport ? overviewRefreshing.current.task : undefined;
        if (overviewDue && !overviewTask) {
          if (rosterDue) {
            refreshRoster.current = false;
            lastOverviewRead.current = now;
          }
          lastInboxRead.current = now;
          const queued = syncOverview(rosterDue ? mobileOverviewSections : ["inbox"]).catch(async () => {
            if (!sameScope() || !transport.isReady) return;
            if (rosterDue) {
              setDirectoryState("failed");
              // Directory and inbox are independent. A directory outage must not hide a decision.
              try { await syncOverview(["inbox"]); return; } catch {}
            }
            if (sameScope()) setInboxFailed(true);
          }).finally(() => {
            if (overviewRefreshing.current?.task !== queued) return;
            overviewRefreshing.current = undefined;
            if (refreshRoster.current) nextSync.current = 0;
          });
          overviewRefreshing.current = { transport, task: queued };
          overviewTask = queued;
        }
        // A large sidebar refresh must not delay the next conversation delta.
        if (!r) {
          await overviewTask;
          return;
        }
        try { await syncRoom(); }
        catch (error) {
          if (!current()) return;
          if (errorText(error) === "请求超时，操作结果待核对") {
            nextSync.current = Date.now() + 3000;
          }
          if (!transport.isReady) throw error;
          if (current()) {
            if (!messagesRef.current.length && !roomHistoryChecked.current) setHistoryState("failed");
            else setStaleWork(true);
          }
        }
      } catch (error) {
        if (!current()) return;
        const code = errorText(error);
        suspendedReconnect.current = ["mobile_auth_required", "mobile_device_revoked", "mobile_host_key_changed", "mobile_authority_unproven", "电脑身份不一致"].includes(code);
        const failures = ++reconnectFailures.current;
        reconnectAfter.current = Date.now() + mobileRetryDelay(failures);
        setConnecting(false);
        setOffline(!transport.isReady);
        setStatus(suspendedReconnect.current ? "连接已失效，请重新配对" : failures >= mobileReconnectLimit
          ? "自动重连未成功 · 显示已同步内容"
          : "正在自动重连 · 显示已同步内容");
      }
    })().finally(() => {
      if (refreshing.current?.task === task) refreshing.current = undefined;
    });
    refreshing.current = { transport, generation: g, task };
    return task;
  }, [call, updateInbox, updateEarlier]);
  useEffect(() => {
    // Approving from search can change the latest message without changing
    // roomId. Refresh on return to the list, including back gestures.
    if (tab === "会话" && !roomRef.current && overview.current.rooms && connection.current?.isReady)
      void refresh();
  }, [tab, refresh]);
  const reconnect = () => {
    if (networkAvailable.current === false) return;
    setError("");
    reconnectFailures.current = 0;
    reconnectAfter.current = 0;
    verifyConnection.current = true;
    void refresh();
  };
  useEffect(() => {
    void computers().then((v) => {
      setSaved(v);
      if (v[0]) setComputer(v[0]);
    }).catch(tell);
    const sub = AppState.addEventListener("change", (state) => {
      const wasActive = active.current;
      active.current = state === "active";
      setForeground(active.current);
      if (!active.current) void draftQueue.flush();
      if (!wasActive && active.current) {
        verifyConnection.current = true;
        void refresh();
      }
    });
    return () => sub.remove();
  }, [refresh]);
  useEffect(() => {
    generation.current++;
    writeBarrier.current.trip();
    const old = connection.current;
    connection.current = undefined;
    old?.close();
    assetIndexes.current.clear();
    blockedAssetRooms.current.clear();
    filesRequest.current++;
    roomView.current = { messages: [] };
    roomWindow.current = undefined;
    overview.current = {};
    watchUntil.current = {reply:0,decision:0};
    groupRosters.current = {};
    setGroupPortraits({});
    inboxRef.current = undefined;
    lastOverviewRead.current = 0;
    lastInboxRead.current = 0;
    refreshRoster.current = true;
    lastOverviewCached.current = 0;
    reconnectFailures.current = 0;
    reconnectAfter.current = 0;
    suspendedReconnect.current = false;
    legacyOverview.current = false;
    verifyConnection.current = false;
    nextSync.current = 0;
    messagesRef.current = [];
    setMessages([]);
    setRooms([]);
    setBots([]);
    setOverviewReady(!computer);
    setDirectoryState("loading");
    setDirectorySyncedAt(undefined);
    setInboxFailed(false);
    setFilesReady(false);
    setInbox(undefined);
    setAttentionSelection(undefined);
    setDirectoryFilter("全部");
    setQueryText("");
    setInboxFilter("全部");
    setFileQuery("");
    setAttentionRoom(false);
    inboxOffset.current = 0;
    restoreInbox.current = false;
    previewRequest.current++;
    setPreview(undefined);
    closeDiff();
    diffPositions.current.clear();
    setFiles([]);
    dismissDialog();
    setUncertain([]);
    setReceiptNotice("");
    automaticQueries.current.clear();
    receiptQueries.current.clear();
    setAttentionOrigin(undefined);
    setReadingAttention(false);
    setTrigger(undefined);
    setRoom(undefined);
    setWork(undefined);
    setRoomMembers([]);
    setUploads([]);
    setError("");
    setOffline(!!computer);
    setConnecting(!!computer);
    if (!computer) return;
    if (computer.authorityLocked) writeGate.current.lock();
    setAuthorityLock(computer.authorityLocked === true);
    setStatus("正在连接电脑");
    const transport = new MobileConnection(
      { ...computer },
      (updated) => {
        const selected = computerRef.current;
        if (connection.current === transport && selected?.credentialId === updated.credentialId)
          void saveComputer({ ...selected, relay: updated.relay, lastEndpoint: updated.lastEndpoint }).catch(() => {});
      },
      (event) => {
        if (connection.current === transport) applyAuthority(event);
      },
      (code) => {
        if (connection.current !== transport) return;
        connectionCycle.current++;
        automaticQueries.current.clear();
        roomWindow.current = undefined;
        refreshing.current = undefined;
        overviewRefreshing.current = undefined;
        refreshRoster.current = true;
        if (code === "mobile_device_revoked" || code === "mobile_auth_required") suspendedReconnect.current = true;
        setOffline(true);
        setDirectoryState("loading");
        setConnecting(false);
        setStatus(suspendedReconnect.current ? "连接已失效，请重新配对" : networkAvailable.current === false ?
          "手机当前未联网" : "正在自动重连 · 显示已同步内容");
        nextSync.current = 0;
        verifyConnection.current = false;
      },
    );
    connection.current = transport;
    const cacheToken = writeBarrier.current.token();
    const current = () => connection.current === transport && computerRef.current?.credentialId === computer.credentialId;
    const canHydrate = () => current() && writeBarrier.current.accepts(cacheToken);
    overviewLoaded.current = (async () => {
      const [cached, portraits] = await Promise.all([
        readCache(computer, "overview"), readCache(computer, "group-rosters"),
      ]);
      const [rooms, bots] = cached ? [undefined, undefined] :
        await Promise.all([readCache(computer, "rooms"), readCache(computer, "bots")]);
      if (!canHydrate()) return;
      groupRosters.current = portraits ?? {};
      setGroupPortraits(groupRosters.current);
      overview.current = restoreMobileOverview(cached, rooms, bots);
      setDirectorySyncedAt(overview.current.directorySyncedAt);
      if (overview.current.rooms) setRooms(overview.current.rooms.value);
      if (overview.current.bots) setBots(overview.current.bots.value);
      if (overview.current.inbox) {
        inboxRef.current = overview.current.inbox.value;
        setInbox(inboxRef.current);
      }
    })().catch((error) => {
      if (canHydrate()) tell(error);
    }).finally(() => {
      if (canHydrate()) setOverviewReady(true);
    });
    void overviewLoaded.current.then(() => {
      void pruneRoomViews(computer, canHydrate).catch(tell);
      void pruneAssetCache(computer, canHydrate).catch(tell);
    });
    void getPending(computer);
    const handleNetwork = (state: Network.NetworkState) => {
      if (!current() || typeof state.isConnected !== "boolean" || state.type === Network.NetworkStateType.UNKNOWN) return;
      const signature = [state.type, state.isConnected].join(":");
      transport.preferRelay = state.type === Network.NetworkStateType.CELLULAR;
      const previous = networkSignature.current;
      networkSignature.current = signature;
      networkAvailable.current = state.isConnected;
      if (!state.isConnected) {
        if (!transport.isReady) {
          setConnecting(false);
          setOffline(true);
          setStatus("手机当前未联网");
        }
        return;
      }
      if (previous && previous !== signature) {
        reconnectFailures.current = 0;
        reconnectAfter.current = 0;
        verifyConnection.current = true;
        void refresh();
      }
    };
    const network = Network.addNetworkStateListener(handleNetwork);
    void Network.getNetworkStateAsync().then(handleNetwork).catch(() => {});
    return () => {
      network.remove();
      if (connection.current === transport) connection.current = undefined;
      transport.close();
    };
  }, [computer?.credentialId, computer?.secret, refresh]);
  useEffect(() => {
    const id = setInterval(() => void refresh(false), 500);
    const heartbeat = setInterval(() => {
      const transport = connection.current;
      if (active.current && transport?.isReady) {
        void transport.checkAlive(15000).catch(() => {});
      }
    }, 5000);
    return () => {
      clearInterval(id);
      clearInterval(heartbeat);
    };
  }, [refresh]);
  useEffect(() => {
    const g = ++generation.current;
    watchUntil.current.reply = 0;
    roomView.current = { messages: [] };
    roomWindow.current = undefined;
    lastRoomCached.current = 0;
    nextSync.current = 0;
    roomLoaded.current = Promise.resolve();
    olderLoading.current = false;
    olderError.current = false;
    historyDrag.current = false;
    roomHistoryChecked.current = false;
    visit.current = room && computer ? beginRoomVisit(room) : undefined;
    setVisibleTail(undefined);
    setVerifiedTail(undefined);
    transcriptThrough.current = 0;
    updateEarlier(undefined);
    setLoadingEarlier(false);
    setEarlierFailed(false);
    setHistoryState("loading");
    setRoomCacheReady(!room);
    setStaleWork(false);
    setCatchingUp(false);
    setLoadedDraft(undefined);
    setAttachmentMenu(false);
    setReadingFrom(undefined);
    focusTarget.current=undefined;
    followLatest.current = true;
    followAfterLayout.current = true;
    setLatest(true);
    messagesRef.current = [];
    setMessages([]);
    setWork(undefined);
    setReply(undefined);
    setText("");
    setTokens([]);
    setUploads([]);
    setRoomMembers([]);
    setSkills([]);
    if (!computer) return;
    if (!room) {
      // A just-finished reply can change both the sidebar and inbox. Refresh
      // together on return without polling the entire directory during chat.
      if (overview.current.rooms) void refresh();
      return;
    }
    const key = room.roomId;
    const current = () => g === generation.current && roomRef.current?.roomId === key &&
      computerRef.current?.credentialId === computer.credentialId;
    roomLoaded.current = readCache(computer, "room-view:" + key).then((cached: MobileRoomView | undefined) => {
      if (!current()) return;
      if (cached) {
        roomView.current = cached;
        messagesRef.current = cached.messages;
        setMessages(cached.messages);
        const first = cached.messages[0]?.roomSequence;
        if (first > 1) updateEarlier(first);
        setWork(cached.work);
        setMessageMarks(cached.marks??[]);
        setRoomMembers(cached.members ?? []);
        if (cached.messages.length) setHistoryState("ready");
      }
    }).catch((error) => {
      if (current()) tell(error);
    }).finally(() => {
      if (current()) setRoomCacheReady(true);
    });
    void draftQueue.flush().then(() => current() ? readCache(computer, "draft:" + key) : undefined)
      .then((v) => {
        if (!current()) return;
        const seeded=initialDraft.current?.roomId===key?initialDraft.current:undefined;
        if(seeded)initialDraft.current=undefined;
        const restored = seeded?.append&&v?.text?[v.text,seeded.text].join("\n\n"):v?.text??seeded?.text??"";
        restoreText(restored);
        setEditVersion((v?.editVersion ?? 0) + (restored !== (v?.text ?? "") ? 1 : 0));
        setTokens(v?.tokens ?? []);
        setUploads(v?.uploads ?? []);
        if (v?.replyToMessageId) setReply({ messageId: v.replyToMessageId, text: "已引用消息" });
      })
      .catch(() => {})
      .finally(() => { if (current()) setLoadedDraft(draftKey); });
    void refresh();
  }, [room?.roomId, computer?.credentialId, refresh, updateEarlier]);
  useEffect(() => {
    if (!computer || !room || !draftReady) return;
    const c = computer,
      r = room;
    const token = writeBarrier.current.token();
    const allowed = () => writeBarrier.current.accepts(token) && computerRef.current?.credentialId === c.credentialId &&
      !blockedAssetRooms.current.has(r.roomId);
    draftQueue.schedule(async () => {
      if (allowed()) await writeCache(c, "draft:" + r.roomId, {
        text, editVersion, tokens, uploads, replyToMessageId: reply?.messageId,
      }, allowed);
    });
  }, [draftKey, draftReady, text, editVersion, tokens, uploads, reply?.messageId]);
  useEffect(() => () => { void draftQueue.flush(); }, [draftKey, draftQueue]);
  useEffect(() => {
    const handler = ({ url }: { url: string }) => {
      if (url.startsWith("kteam://pair")) {
        setRoom(undefined);
        pairAction.current(url);
      }
    };
    const sub = Linking.addEventListener("url", handler);
    void Linking.getInitialURL().then((url) => {
      if (url) handler({ url });
    });
    return () => sub.remove();
  }, []);
  useEffect(() => {
    let current = true;
    setSkills([]);
    if (
      !room ||
      !["direct", "assistant"].includes(room.kind) ||
      members.length !== 1
    )
      return;
    void call("skills.list", { roomId: room.roomId, botId: members[0].botId })
      .then((v) => {
        if (current)
          setSkills(
            (v.skills ?? []).filter(
              (s: any) => s.enabled && !s.sourceError && !s.versionChanged,
            ),
          );
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [room?.roomId, members.map((m) => m.botId).join(",")]);
  useEffect(() => {
    const listener = Keyboard.addListener("keyboardDidHide", () => {
      if (followAfterLayout.current) {
        list.current?.scrollToOffset({ offset: 0, animated: false });
      }
    });
    return () => listener.remove();
  }, []);
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (room) {
        leaveRoom();
        return true;
      }
      if (tab === "收件箱") {
        leaveInbox();
        return true;
      }
      if (tab === "我") {
        cancelPair();
        leaveSettings();
        return true;
      }
      if (tab !== "会话") {
        setTab("会话");
        return true;
      }
      if (queryText) { setQueryText(""); return true; }
      return false;
    });
    return () => sub.remove();
  }, [room, tab, attentionRoom, attentionSelection, attachmentMenu, queryText]);
  const pair = async (link: string) => {
    if (pairingActive.current) return;
    pairingActive.current = true;
    setPairRetry(undefined);
    pairConfirmed.current = false;
    heldPair.current = null;
    setRoom(undefined);
    setTab("我");
    setPairingPhase("connecting");
    setPairCode("");
    const attempt = ++pairGeneration.current;
    setPairing(true);
    setScan(false);
    setError("");
    let transport: MobileConnection | undefined;
    try {
      const invite = parseInvitation(link);
      const previous = pairingCandidate.current;
      const candidate =
        previous?.credentialId === invite.inviteId &&
        previous.publicKey === invite.publicKey &&
        previous.secret === invite.secret
          ? previous
          : pairingComputer(invite, await deviceIdentity());
      if (attempt !== pairGeneration.current) return;
      pairingCandidate.current = candidate;
      const fingerprint = (
        await Crypto.digestStringAsync(
          Crypto.CryptoDigestAlgorithm.SHA256,
          candidate.key.publicKey,
        )
      ).slice(0, 12);
      const shortCode = invite.confirmation === mobilePairConfirmation
        ? mobilePairConfirmationCode(await Crypto.digestStringAsync(
          Crypto.CryptoDigestAlgorithm.SHA256,
          mobilePairClaimMaterial(invite.inviteId, candidate.key.publicKey),
        ))
        : undefined;
      if (attempt !== pairGeneration.current) return;
      setPairingName(invite.computerName);
      transport = new MobileConnection(candidate);
      pairingConnection.current = transport;
      await transport.connect();
      let finished = false;
      let commitTask: Promise<boolean> | undefined;
      const commit = async (v: any) => {
        if (finished) return true;
        if (commitTask) return commitTask;
        const connection = transport;
        if (!connection) throw Error("配对连接已断开");
        const decision = acceptPairing({
          confirmed: pairConfirmed.current,
          paired: v.paired,
          localFingerprint: fingerprint,
          remoteFingerprint: v.fingerprint,
          deviceId: v.deviceId,
          secret: v.secret,
          epoch: v.epoch,
        });
        if (!decision.persist) {
          if (v.paired && v.fingerprint && v.fingerprint !== fingerprint)
            throw Error("配对请求与这部设备不一致");
          return false;
        }
        const saved = {
          ...candidate,
          credentialId: decision.deviceId,
          allowApprovals: v.allowApprovals,
          allowTaskReview: v.allowTaskReview===true,
          secret: decision.secret,
          epoch: decision.epoch,
          appliedRevokeSeq: 0,
          authorityLocked: false,
        };
        commitTask = (async () => {
          await connection.call("pair", { action: "finish" });
          await saveComputer(saved);
          finished = true;
          if (attempt !== pairGeneration.current) return true;
          pairingCandidate.current = undefined;
          heldPair.current = null;
          setSaved(await computers());
          setComputer(saved);
          dismissRevocation();
          setManualPair(false);
          setPairLink("");
          setTab("会话");
          return true;
        })().finally(() => { commitTask = undefined; });
        return commitTask;
      };
      commitPair.current = commit;
      let claimReceived = false;
      while (
        attempt === pairGeneration.current &&
        Date.now() < invite.expiresAt
      ) {
        if (finished) return;
        const v = await transport.call("pair", {
          name: Platform.OS === "ios" ? (Platform.isPad ? "我的 iPad" : "我的 iPhone") :
            Platform.OS === "web" ? "我的浏览器" : "我的 Android",
          ...(shortCode ? { confirmation: mobilePairConfirmation } : {}),
        });
        if (attempt !== pairGeneration.current) return;
        if (!claimReceived) {
          claimReceived = true;
          setPairCode(v.confirmation === mobilePairConfirmation && shortCode ? shortCode : fingerprint);
          setPairingPhase("confirming");
          setStatus("请核对配对码");
        }
        if (v.paired) {
          heldPair.current = v;
          if (pairConfirmed.current && (await commit(v))) return;
        }
        await new Promise((r) => setTimeout(r, 1200));
      }
      throw Error("配对已取消或二维码已过期");
    } catch (e) {
      if (attempt !== pairGeneration.current) return;
      const code = errorText(e);
      if (code === "暂时无法连接电脑") {
        setPairRetry(link);
        setError("配对信息已读取。连接电脑失败，请确认电脑已唤醒、两端网络可用后重试。");
      } else if (code === "mobile_auth_required" || code.includes("过期")) {
        setError(manualPair ? "配对链接已失效，请在电脑上刷新二维码并复制新链接。" :
          "配对邀请已失效，请在电脑上刷新二维码后重新扫描。");
      } else {
        tell(e);
      }
    } finally {
      transport?.close();
      if (pairingConnection.current === transport)
        pairingConnection.current = undefined;
      if (attempt === pairGeneration.current) {
        pairingActive.current = false;
        setPairing(false);
        if (manualPair) requestAnimationFrame(() => {
          const input = pairInput.current;
          if (attempt !== pairGeneration.current || !input) return;
          input.focus();
          if (Platform.OS === "web") (input as {select?:()=>void}).select?.();
        });
      }
    }
  };
  pairAction.current = (link) => {
    void pair(link);
  };
  const openReferencedMessage=useCallback(async(target:string,anchor:MessageAnchor)=>{
    try{
      await call("messages.reference",{roomId:target,sourceRoomId:anchor.roomId,messageId:anchor.messageId});
      const value=await call("messages.get",anchor);
      if(roomRef.current?.roomId!==target)return;
      setPreview({kind:"markdown",name:"引用原消息",content:messageDisplayText(value.message)});
    }catch(error){setError(errorText(error));}
  },[call]);
  const openRoom = (r: any, receipt?: any) => {
    Keyboard.dismiss();
    setTrigger(receipt?.originId && receipt.sourceRoomId === r.roomId
      ? {roomId:r.roomId,messageId:receipt.originId} : undefined);
    setAttentionRoom(false);
    setRoom(r);
    setTab("会话");
  };
  const openInboxRoom = (roomId: string) => {
    const target = rooms.find((item) => item.roomId === roomId);
    if (!target) {
      tell(Error("当前无法打开原会话"));
      return;
    }
    setAttentionRoom(true);
    setRoom(target);
    setTab("会话");
  };
  const loadOlder = useCallback(async (retry = false) => {
    const r = roomRef.current,
      transport = connection.current,
      before = earlierBoundary.current,
      g = generation.current;
    if (olderLoading.current || olderError.current && !retry || !r || !transport?.isReady || before === undefined) return;
    const current = () => active.current && generation.current === g && connection.current === transport && roomRef.current?.roomId === r.roomId;
    olderLoading.current = true;
    olderError.current = false;
    setEarlierFailed(false);
    setLoadingEarlier(true);
    try {
      let cursor: number | undefined = before;
      // Some pages contain only internal events. Walk past those without a tap.
      while (cursor !== undefined) {
        const page = await call("messages.page", { roomId: r.roomId, before: cursor, tail: true }, 8500);
        if (!current() || earlierBoundary.current !== before) return;
        cursor = mobileHistoryBefore(page, cursor);
        if (!page.messages.length && cursor !== undefined) continue;
        updateEarlier(cursor);
        const next = mergeMessages(messagesRef.current, page.messages);
        messagesRef.current = next;
        roomView.current = { ...roomView.current, messages: next };
        setMessages(next);
        break;
      }
    } catch {
      if (current()) {
        olderError.current = true;
        setEarlierFailed(true);
      }
    } finally {
      if (generation.current === g) {
        olderLoading.current = false;
        setLoadingEarlier(false);
      }
    }
  }, [call, updateEarlier]);
  const loadNearHistoryEdge = (event: NativeScrollEvent) => {
    const { contentSize, layoutMeasurement, contentOffset } = event;
    if (historyDrag.current && contentSize.height - layoutMeasurement.height - contentOffset.y <= layoutMeasurement.height * 0.3) {
      void loadOlder();
    }
  };
  useEffect(() => {
    if (!offline && !messages.length && earlier !== undefined && historyState === "ready") void loadOlder();
  }, [offline, messages.length, earlier, historyState, loadOlder]);
  const openAsset = useCallback(async (target: AssetTarget, siblings?: any[]) => {
    const request = ++previewRequest.current;
    closeDiff();
    const context = { ...target, target, siblings };
    const show = (value: any) => {
      if (request !== previewRequest.current) return;
      const next = { ...context, ...value };
      previewRef.current = next;
      setPreview(next);
    };
    show({ loading: true });
    try {
      const result = await readAsset(target, { onCached: value => show({ ...value, cached: true }) });
      show({ ...result.preview, cached: result.cached });
    } catch (error) {
      show({ error: names[errorText(error)] ?? errorText(error) });
    }
  }, [readAsset]);
  const viewFile = useCallback(async (file: any, siblings?: any[]) => {
    const roomId = file.roomId ?? roomRef.current?.roomId;
    if (!roomId) return;
    if (connection.current?.isReady) void loadArtifactIndex(roomId).catch(() => {});
    await openAsset({
      roomId,
      toolCallId: file.toolCallId ?? file.id,
      name: file.name ?? file.file?.name ?? "产物",
      sha256: file.sha256 ?? file.file?.sha256,
    }, siblings);
  }, [openAsset, loadArtifactIndex]);
  useEffect(() => {
    const cached = previewRef.current;
    if (!offline && cached?.cached && cached.target) void openAsset(cached.target, cached.siblings);
  }, [offline, openAsset]);
  const closePreview = () => {
    previewRequest.current++;
    closeDiff();
    previewRef.current = undefined;
    setPreview(undefined);
  };
  const openDiff = async () => {
    if (!preview?.toolCallId) return;
    const request = ++diffRequest.current;
    setDiff({});
    try {
      const view = await call("artifacts.review", { roomId:preview.roomId, toolCallId:preview.toolCallId });
      if (request === diffRequest.current) setDiff({view});
    } catch (e) {
      if (request !== diffRequest.current) return;
      const code = errorText(e);
      setDiff({error:{
        mobile_method_forbidden:"请更新电脑端以查看版本差异。",
        artifact_review_unavailable:"工作交付后可查看差异。",
        artifact_review_text_unavailable:"此产物超出行内审阅的文本范围。",
        generated_file_changed:"产物已更新，请从原工作打开新版本。",
      }[code] ?? names[code] ?? code});
    }
  };
  const currentDraft = useRef({ text, editVersion, tokens, uploads, replyToMessageId: reply?.messageId });
  currentDraft.current = { text, editVersion, tokens, uploads, replyToMessageId: reply?.messageId };
  const completeReceipt = async (target: Computer, item: PendingOperation, completed: boolean, result?:any) => {
    const current = () => computerRef.current?.secret === target.secret;
    const sent = item.input;
    if (completed && isAttachmentEdit(item) && sent?.roomId) {
      const roomId = sent.roomId;
      const allowed = () => current() && !blockedAssetRooms.current.has(roomId);
      // Only persist the handle and display name, even if the user switched
      // conversations while the picker or the original receipt was open.
      await draftQueue.enqueue(async () => {
        if (!allowed()) return;
        const key = "draft:" + roomId;
        const draft = await readCache(target, key) ?? { text: "", tokens: [], uploads: [] };
        const before = draft.uploads ?? [];
        const next = reconcileDraftUploads(before, item, result);
        if (next !== before && allowed()) await writeCache(target, key, { ...draft, uploads: next }, allowed);
      });
      if (allowed() && roomRef.current?.roomId === roomId)
        setUploads(before => reconcileDraftUploads(before, item, result));
    }
    if (completed && isMessageOperation(item) && !item.voice && sent?.roomId && typeof sent.text === "string") {
      const expected = { ...sent, text: sent.text, editVersion: item.editVersion };
      const roomId = sent.roomId;
      const allowed = () => current() && !blockedAssetRooms.current.has(roomId);
      await draftQueue.enqueue(async () => {
        if (!allowed()) return;
        const draft = await readCache(target, "draft:" + roomId);
        if (draft && matchesSentDraft(draft, expected) && allowed())
          await writeCache(target, "draft:" + roomId, {text:"",tokens:[],uploads:[]}, allowed);
        else if (draft && sent.uploadIds?.length && allowed())
          await writeCache(target, "draft:" + roomId, {
            ...draft, uploads: reconcileDraftUploads(draft.uploads ?? [],item),
          }, allowed);
      });
      if (allowed() && roomRef.current?.roomId === roomId && matchesSentDraft(currentDraft.current, expected)) {
        setText("");
        setTokens([]);
        setUploads([]);
        setReply(undefined);
      } else if (allowed() && roomRef.current?.roomId === roomId && sent.uploadIds?.length)
        setUploads(before => reconcileDraftUploads(before, item));
    }
    if (!current()) return;
    if(completed&&item.method==="notes.save"&&sent?.roomId)await settleNote(target,sent);
    if(!current())return;
    await retirePhotos(target,item,completed,result);
    await settlePending(target, item.key, item.operationId);
    await getPending(target);
    if (current() && !isAttachmentEdit(item)) await refresh();
    // Only the sheet that submitted this exact intent may navigate. A manual
    // check later or another sheet with the same name must stay where it is.
    const focus=creating.current;
    if(!completed||!current()||!focus||focus.operationId!==item.operationId||
      activePanel.current!==focus.panel||roomRef.current||!isCreationOperation(item))return;
    const created=item.method==="groups.create"?result?.room:result;
    if(!created?.roomId)return;
    creating.current=undefined;
    setToolPanel(undefined);
    setQueryText("");
    if(item.method==="groups.create")openRoom({...created,kind:"group"});
    else if(created.bot?.id){
      const preset=memberPresets.find(row=>row.id===created.presetId);
      if(preset)initialDraft.current={roomId:created.roomId,text:preset.firstTask};
      openRoom({roomId:created.roomId,kind:"direct",botId:created.bot.id,title:created.bot.name});
    }
  };
  const reviewMissingDecision = async (target:Computer, item:PendingOperation, current:()=>boolean, automatic = false) => {
    const snapshot = await call("inbox.read");
    if (!current() || !updateInbox(snapshot)) return false;
    const state = missingDecisionState(item,snapshot);
    if (state === "retry") {
      if (computerRef.current?.allowApprovals === false) {
        if (!automatic) setReceiptNotice(names.mobile_approval_not_granted);
        return false;
      }
      return snapshot.approvals.find((row:{id:string}) => row.id === item.input?.id);
    }
    if (state === "unverified") {
      if (!automatic) setReceiptNotice("原审批已变化或暂时无法核实。请在电脑上核对，未重新提交。");
      return false;
    }
    await completeReceipt(target,item,false);
    if (current()) setReceiptNotice("未查到本机提交记录。" + pendingReference(item) + " " + state + "，未重新提交。");
    return false;
  };
  const checkSend = async (item: PendingOperation, automatic = false) => {
    const target = computer;
    const transport = connection.current;
    if (!target || !transport?.isReady || receiptQueries.current.has(item.operationId)) return;
    const current = () => connection.current === transport && computerRef.current?.secret === target.secret;
    receiptQueries.current.add(item.operationId);
    if (!automatic) setBusy(true);
    try {
      const v = await call("operations.get", { operationId: item.operationId });
      if (!current()) return;
      if (v.status === "completed" || v.status === "rejected") {
        await completeReceipt(target, item, v.status === "completed",v.result);
        if (!current()) return;
        if (v.status === "rejected") setError(previous => previous === (names[v.code] ?? v.code) ? "" : previous);
        setReceiptNotice(receiptText(item, v) + (v.status === "rejected" ? names[v.code] ?? "" : ""));
      } else if (v.status === "not_received" && item.method === "attachments.stage") {
        if (!automatic) showDialog(
          "电脑暂未收到附件",
          pendingReference(item) + "。手机没有保存待上传的文件内容。你可以稍后再核对，或取消这次添加后重新选择。",
          [
            { text: "稍后核对", style:"cancel" },
            { text: "取消这次添加", onPress: () => { if (current()) void retrySend(item, true); } },
          ],
        );
      } else if (v.status === "not_received" && canRetryWithOriginalId(item)) {
        const approval = item.method === "approvals.decide"
          ? await reviewMissingDecision(target,item,current,automatic) : undefined;
        if (item.method === "approvals.decide" && !approval) return;
        if (automatic || !current()) return;
        const source = rooms.find(row => row.roomId === (item.sourceRoomId ?? item.input?.roomId));
        showDialog(
          "电脑暂未查到原操作",
          retryDescription(item,source ? roomTitle(source) : undefined,approval),
          [
            { text: "取消", style:"cancel" },
            { text: "使用原编号重试", onPress: () => { if (current()) void retrySend(item); } },
          ],
        );
      } else if (!automatic) setReceiptNotice(receiptText(item,v));
    } catch (e) {
      if (!automatic && current()) tell(e);
    } finally {
      receiptQueries.current.delete(item.operationId);
      if (!automatic) setBusy(false);
    }
  };
  const retrySend = async (item: PendingOperation, discardUpload = false) => {
    const target = computer;
    const transport = connection.current;
    if (!target || !transport?.isReady || !item.method || !item.input ||
      (discardUpload ? item.method !== "attachments.stage" || !item.input.roomId || !item.input.id : !canRetryWithOriginalId(item)) ||
      receiptQueries.current.has(item.operationId) || writeGate.current.locked) return;
    const current = () => connection.current === transport && computerRef.current?.secret === target.secret;
    receiptQueries.current.add(item.operationId);
    setBusy(true);
    try {
      const stamp = writeGate.current.stamp();
      const receipt = await call("operations.get", {operationId:item.operationId});
      if (!current()) return;
      if (receipt.status !== "not_received") {
        if (receipt.status === "completed" || receipt.status === "rejected")
          await completeReceipt(target,item,receipt.status === "completed",receipt.result);
        if (current()) setReceiptNotice(receiptText(item,receipt));
        return;
      }
      // There are no file bytes to replay. On explicit cancellation, tombstone
      // this upload ID so even a delayed stage cannot leave an orphan on the Host.
      if (discardUpload) {
        const operationId = "discard_" + item.operationId;
        const discard = await call("operations.get", { operationId });
        if (!current()) return;
        if (discard.status === "not_received") {
          writeGate.current.ensure(stamp,false);
          await call("attachments.cancel", { operationId, roomId: item.input.roomId, id: item.input.id });
        } else if (discard.status !== "completed") {
          setReceiptNotice("取消添加的结果尚未确认，请在电脑核对。");
          return;
        }
        if (current()) await completeReceipt(target,item,false);
        if (current()) setReceiptNotice("已取消这次添加。需要时请重新选择文件。");
        return;
      }
      if (item.method === "approvals.decide") {
        if (!await reviewMissingDecision(target,item,current) || !current()) return;
      } else if (isCreationOperation(item)||isWorkspaceChange(item)) {
        const digest = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, JSON.stringify([item.method,item.input]));
        if (!current() || item.key !== "tool-intent:"+digest) return;
      }
      writeGate.current.ensure(stamp,false);
      const result = await call(item.method, { ...item.input, operationId: item.operationId });
      if (!current()) return;
      await completeReceipt(target,item,true,result);
      if (current()) setReceiptNotice(receiptText(item,{status:"completed",result}));
    } catch (e) {
      if (current()) tell(e);
    } finally {
      receiptQueries.current.delete(item.operationId);
      setBusy(false);
    }
  };
  // A new directory can signal that desktop finished a creation. Only the receipt
  // for this device and operation can resolve it, never the directory itself.
  const memberDirectory = uncertain.some(isCreationOperation)
    ? JSON.stringify(rooms.filter(row => row.kind === "direct" || row.kind === "group").map(row => row.roomId).sort()) : "";
  const recentDecisions = uncertain.filter(item => item.method === "approvals.decide" &&
    inbox?.recentApprovals?.some((row:any) => row.id === item.input?.id)).map(item => item.operationId);
  const recentDecisionKey = recentDecisions.join(",");
  const reconcilePending = useEffectEvent(async () => {
    if (offline || writesLocked || busy || !connection.current?.isReady) return;
    const transport = connection.current;
    for (const item of uncertain) {
      if (connection.current !== transport || !transport.isReady) return;
      const version = isCreationOperation(item) ? memberDirectory :
        recentDecisions.includes(item.operationId) ? "closed" : "";
      if (automaticQueries.current.get(item.operationId) === version || receiptQueries.current.has(item.operationId)) continue;
      if ((isMessageOperation(item) || isAttachmentEdit(item)) && room?.roomId === item.input?.roomId && !draftReady) continue;
      automaticQueries.current.set(item.operationId,version);
      await checkSend(item,true);
    }
  });
  useEffect(() => {
    void reconcilePending();
  }, [offline, writesLocked, uncertain, busy, draftReady, computer?.credentialId, memberDirectory, recentDecisionKey]);
  // A desktop continuation may finish just after the directory came back.
  // Query only the original receipt while the phone is active. A subsequent
  // directory change and manual verification still work after this short window.
  const pendingCreations = uncertain.filter(isCreationOperation)
    .map(item => item.operationId).sort().join(",");
  const checkCreations = useEffectEvent(async () => {
    if (busy || offline || writesLocked || !active.current || !connection.current?.isReady) return;
    const transport = connection.current;
    for (const item of uncertain) {
      if (transport !== connection.current || !transport.isReady || !active.current) return;
      if (isCreationOperation(item)) await checkSend(item,true);
    }
  });
  useEffect(() => {
    if (!pendingCreations || offline || writesLocked || directoryState !== "ready") return;
    const timers = [2500,6000,11000].map(delay => setTimeout(() => void checkCreations(),delay));
    return () => timers.forEach(timer => clearTimeout(timer));
  }, [pendingCreations,offline,writesLocked,directoryState,computer?.credentialId]);
  const mentionOptions = room?.kind === "direct" || room?.kind === "assistant"
    ? botMentionMembers(bots.filter(bot => bot.canContact && !members.some(member => member.botId === bot.id)))
    : botMentionMembers(members.map(({botId, name}) => ({id: botId, name})));
  useEffect(() => {
    if (sendFeedback?.phase !== "sent") return;
    const timer = setTimeout(() => setSendFeedback(current => current === sendFeedback ? undefined : current), 10000);
    return () => clearTimeout(timer);
  }, [sendFeedback]);
  const send = async (voice?: { text: string; active: () => boolean }) => {
    if (!room || !computer || sending.current) return;
    if (voice ? !voiceAllowed || !voice.active() || !voice.text.trim() || voice.text.trimStart().startsWith("/") : !canSend) return;
    if(!voice && isPluginCommand(text)){setToolPanel({kind:"commands",roomId:room.roomId});return;}
    const currentComputer = () => computerRef.current?.credentialId === computer.credentialId;
    const currentRoom = () => currentComputer() && roomRef.current?.roomId === room.roomId;
    sending.current = true;
    setReceiptNotice("");
    focusTarget.current=undefined;
    setTrigger(undefined);
    setAttachmentMenu(false);
    setBusy(true);
    const operationId = uid(),
      id = "msg_" + uid(),
      mentions = voice ? [] : selectedMentions(text, tokens, mentionOptions),
      method = !voice && uploads.length ? "attachments.send" : "messages.send",
      input: any = {
        roomId: room.roomId,
        id,
        text: voice?.text ?? text,
        mentions,
        ...(!voice && reply ? { replyToMessageId: reply.messageId } : {}),
      };
    if (!voice && uploads.length) input.uploadIds = uploads.map((v) => v.id);
    else input.createdAt = new Date().toISOString();
    const item = { operationId, method, input, createdAt: Date.now(), voice: !!voice, editVersion };
    const scope = writeBarrier.current.token();
    const feedback = { credentialId: computer.credentialId, roomId: room.roomId, messageId: id, phase: "sending" as const };
    setSendFeedback(feedback);
    try {
      await savePending(computer, operationId, item);
      if (!currentComputer() || (voice && (!currentRoom() || !voice.active() || !writeBarrier.current.accepts(scope)))) {
        await clearPending(computer, operationId);
        setSendFeedback(current => current === feedback ? undefined : current);
        return;
      }
      const delivered = await call(method, { ...input, operationId });
      setSendFeedback(current => current === feedback
        ? { ...feedback, messageId: delivered?.message?.messageId ?? delivered?.messageId ?? id, phase: "sent" }
        : current);
      await clearPending(computer, operationId);
      if (input.uploadIds && currentComputer()) await retirePhotos(computer,item,true);
      if (!voice && currentRoom()) {
        if (matchesSentDraft(currentDraft.current, { ...input, editVersion })) {
          setText("");
          setTokens([]);
        }
        setUploads(value => value.filter(file => !input.uploadIds?.includes(file.id)));
        setReply((value: any) => value === reply ? undefined : value);
      } else if (!voice && currentComputer()) {
        // The user left while the network was busy. Do not restore the sent draft on return.
        const allowed = () => currentComputer() && writeBarrier.current.accepts(scope) &&
          !blockedAssetRooms.current.has(room.roomId);
        await draftQueue.enqueue(async () => {
          if (!allowed()) return;
          const key = "draft:" + room.roomId;
          const saved = await readCache(computer, key);
          if (saved && matchesSentDraft(saved, { ...input, editVersion }) && allowed()) {
            await writeCache(computer, key, { text: "", tokens: [], uploads: [] }, allowed);
          } else if (saved && input.uploadIds?.length && allowed()) {
            await writeCache(computer, key, {
              ...saved, uploads: saved.uploads?.filter((file: DraftUpload) => !input.uploadIds.includes(file.id)) ?? [],
            }, allowed);
          }
        });
      }
      if (!currentComputer()) return;
      await getPending(computer);
      if (currentRoom()) watchUntil.current.reply = Date.now() + 2500;
      await refresh();
      if (!currentRoom()) return;
      followLatest.current = true;
      setReadingFrom(undefined);
      followAfterLayout.current = true;
      setLatest(true);
      list.current?.scrollToOffset({ offset: 0 });
      return delivered?.message?.messageId ?? delivered?.messageId ?? id;
    } catch (e) {
      setSendFeedback(current => current === feedback ? undefined : current);
      if (!currentComputer()) return;
      if (e instanceof MobileWriteRefused && !e.sent) await clearPending(computer, operationId).catch(() => {});
      if (errorText(e) === "upstream_rejected") setError("发送操作未完成，草稿已保留。请先查看会话中是否已有这条消息。");
      else if (!needsMobileReceipt(errorText(e))) tell(e);
      await getPending(computer);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  const draftGeneration = generation.current;
  const stillEditing = () => generation.current === draftGeneration &&
    computerRef.current?.credentialId === computer?.credentialId && roomRef.current?.roomId === room?.roomId;
  const editingAttachment = useRef(false);
  const [readingPhoto, setReadingPhoto] = useState<ReadingPhoto>();
  const [removingId, setRemovingId] = useState<string>();
  const photoStrip = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const changeAttachment = async (id: string, file?: { name: string; data: string }, thumbnail?: string) => {
    if (!computer || !room || !stillEditing() || editingAttachment.current) return;
    const stamp = writeGate.current.stamp();
    const operationId = uid();
    const input = { roomId: room.roomId, id };
    const method = file ? "attachments.stage" : "attachments.cancel";
    const item = { key: "pending:" + operationId, operationId, input, method, createdAt: Date.now() };
    const allowed = roomCacheGuard(computer, room.roomId);
    editingAttachment.current = true;
    receiptQueries.current.add(operationId);
    setReceiptNotice("");
    setError("");
    try {
      // Never copy the payload, path or picker URI into pending storage.
      await savePending(computer, operationId, item);
      if (thumbnail && stillEditing() && allowed()) {
        // Cache just the bounded derivative, separately from draft and operation receipts.
        await writeCache(computer, draftPhotoKey(input.roomId, id), thumbnail, allowed).catch(() => {});
      }
      if (!stillEditing() || !allowed()) {
        if (thumbnail && allowed()) await retirePhotos(computer, item, false);
        await clearPending(computer, operationId);
        return;
      }
      writeGate.current.ensure(stamp,false);
      const result = await call(method, { operationId, ...input, ...file });
      await completeReceipt(computer, item, true, result);
      const notice = file && stageNotice(result);
      if (notice && stillEditing()) setReceiptNotice(notice);
    } catch (e) {
      if (e instanceof MobileWriteRefused && !e.sent) {
        await clearPending(computer, operationId).catch(() => {});
        if (thumbnail && allowed()) await retirePhotos(computer, item, false);
      }
      if (stillEditing() && !needsMobileReceipt(errorText(e))) tell(e);
    } finally {
      editingAttachment.current = false;
      receiptQueries.current.delete(operationId);
      await getPending(computer);
    }
  };
  const readingFile = useRef(false);
  const stageSelection = async (name: string, read: () => Promise<string|undefined>, fromLibrary = false) => {
    if (!stillEditing() || !draftReady || !draftKey || readingFile.current || editingAttachment.current) return;
    readingFile.current = true;
    const id = "upload_" + uid();
    const key = draftGeneration + ":" + draftKey;
    const photo = fromLibrary || !!draftPhotoType(name);
    if (photo) setReadingPhoto({key,id,name});
    setBusy(true);
    try {
      const data = await read();
      if (!stillEditing() || data === undefined) return;
      if (Buffer.byteLength(data,"base64") > 4 * 1024 * 1024) throw Error(fileSizeMessage);
      if (fromLibrary) name = pickedPhotoName(name,data);
      const type = draftPhotoType(name);
      const uri = type ? await makeDraftThumbnail(type,data).catch(() => undefined) : undefined;
      if (!stillEditing()) return;
      if (photo) setReadingPhoto({key,id,name,uri,ready:true});
      await changeAttachment(id,{name,data},uri);
    } catch (e) {
      if (stillEditing()) tell(e);
    } finally {
      readingFile.current = false;
      setReadingPhoto(current => current?.id === id ? undefined : current);
      setBusy(false);
    }
  };
  const upload = (uri: string, name: string, fromLibrary = false) => stageSelection(name,async () => {
    const file = new File(uri);
    if (file.size > 4 * 1024 * 1024) throw Error(fileSizeMessage);
    return Buffer.from(await file.arrayBuffer()).toString("base64");
  },fromLibrary);
  const chooseImage = async () => {
    try {
      const r = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
        quality: 0.7,
      });
      if (!r.canceled)
        await upload(r.assets[0].uri, r.assets[0].fileName ?? "image.jpg", true);
    } catch (e) {
      tell(e);
    }
  };
  const chooseFile = async () => {
    try {
      const r = await DocumentPicker.getDocumentAsync({
        copyToCacheDirectory: true,
      });
      if (!r.canceled) await upload(r.assets[0].uri, r.assets[0].name);
    } catch (e) {
      tell(e);
    }
  };
  const paste = async () => {
    setBusy(true);
    try {
      if (await Clipboard.hasImageAsync()) {
        await stageSelection("image.png",async () => {
          const image = await Clipboard.getImageAsync({ format: "png" });
          return image?.data.replace(/^data:[^;]+;base64,/, "");
        });
        return;
      }
      const pasted = await Clipboard.getStringAsync();
      if (stillEditing()) setText((t) => t + pasted);
    } catch (e) {
      tell(e);
    } finally {
      setBusy(false);
    }
  };
  const visibleDirectory = useMemo(() => visibleRooms(rooms), [rooms]);
  const directoryPlaceholder = mobileDirectoryPlaceholder(overviewReady, visibleDirectory.length)
    ?? directoryNotice(directoryState, offline, !!visibleDirectory.length);
  const requestFiles = async () => {
    const owner = computerRef.current;
    const token = writeBarrier.current.token();
    const request = ++filesRequest.current;
    const current = () => request === filesRequest.current && computerRef.current?.credentialId === owner?.credentialId &&
      writeBarrier.current.accepts(token);
    await overviewLoaded.current;
    if (!current()) return;
    const selected = visibleRooms(overview.current.rooms?.value ?? []);
    const project = (source: any, items: ArtifactRow[]) => items
      .filter(() => !blockedAssetRooms.current.has(source.roomId))
      .map(file => ({ ...file, roomId: source.roomId, roomTitle: source.title }));
    try {
      const cached = await Promise.all(selected.map(source => loadArtifactIndex(source.roomId, true)
        .then(items => project(source, items))));
      if (!current()) return;
      const rows = new Map(selected.map((source, index) => [source.roomId, cached[index] ?? []]));
      const show = () => {
        setFiles([...rows.values()].flat().filter(file => !blockedAssetRooms.current.has(file.roomId))
          .sort((a,b) => b.createdAt - a.createdAt));
        setFilesReady(true);
      };
      show();
      if (!connection.current?.isReady || networkAvailable.current === false) return;
      for (let offset = 0; offset < selected.length && current() && connection.current?.isReady; offset += 4) {
        await Promise.all(selected.slice(offset, offset + 4).map(async source => {
          const result = await loadArtifactIndex(source.roomId).catch(() => undefined);
          if (result && current()) rows.set(source.roomId, project(source, result));
        }));
        if (current()) show();
      }
    } catch (error) {
      if (current()) {
        tell(error);
        setFilesReady(true);
      }
    }
  };
  const loadFiles = useRef(requestFiles);
  loadFiles.current = requestFiles;
  const artifactRoomIds = useMemo(() => JSON.stringify(visibleDirectory.map(value => value.roomId)), [visibleDirectory]);
  useEffect(() => {
    if (tab === "产物" && computer) void loadFiles.current();
    return () => { filesRequest.current++; };
  }, [tab, computer?.credentialId, artifactRoomIds, offline]);

  const hotRooms = useMemo(() => recentArtifactRooms(visibleDirectory, room?.roomId), [visibleDirectory, room?.roomId]);
  const prefetchKey = JSON.stringify(hotRooms.map(value => [value.roomId, value.lastMessage?.messageId]));
  const prefetchRooms = useRef(hotRooms);
  prefetchRooms.current = hotRooms;
  useEffect(() => {
    if (offline || !computer) return;
    let stopped = false;
    const timer = setTimeout(() => {
      void (async () => {
        for (const source of prefetchRooms.current) {
          if (stopped || !active.current || !connection.current?.isReady) return;
          const files = await loadArtifactIndex(source.roomId).catch(() => []);
          for (const file of files.filter(file => file.bytes <= 512 * 1024).slice(0, 2)) {
            if (stopped || !active.current) return;
            await readAsset({ ...file, roomId: source.roomId }, { preferCached: true }).catch(() => {});
          }
        }
      })();
    }, 600);
    return () => { stopped = true; clearTimeout(timer); };
  }, [offline, computer?.credentialId, prefetchKey, loadArtifactIndex, readAsset]);
  const decide = async (a: any, decision: string) => {
    if (!computer || busy || deciding.current || computer.allowApprovals === false) return;
    const transport = connection.current;
    const cycle = connectionCycle.current;
    const sameSession = () => connection.current === transport && transport?.isReady &&
      connectionCycle.current === cycle && computerRef.current === computer && !writeGate.current.locked;
    const current = () => computerRef.current?.secret === computer.secret;
    if (writeGate.current.locked) {
      setError("撤销状态未核实，暂不能发送或确认");
      return;
    }
    deciding.current = true;
    setReceiptNotice("");
    setBusy(true);
    let operationId = "";
    let saved = false;
    try {
      const stamp = writeGate.current.stamp();
      operationId =
        "approval_" +
        (await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, a.id)).slice(0, 32);
      if (!current()) return;
      writeGate.current.ensure(stamp,false);
      const earlier = (await pending(computer)).find(
        (item) => item.operationId === operationId || item.input?.id === a.id,
      );
      if (earlier) {
        if (current()) await checkSend(earlier);
        return;
      }
      writeGate.current.ensure(stamp,false);
      const item = {
        operationId,
        method: "approvals.decide",
        sourceRoomId: a.sourceRoomId ?? a.roomId,
        createdAt: Date.now(),
        input: { id: a.id, expectedHash: a.hash, decision },
      };
      await savePending(computer, operationId, item);
      saved = true;
      if (!current()) return;
      writeGate.current.ensure(stamp,false);
      const result = await call("approvals.decide", { ...item.input, operationId });
      if (!current()) return;
      if (result?.matchesRequest === false) setReceiptNotice(receiptText({...item,key:"pending:"+operationId},{status:"completed",result}));
      await clearPending(computer, operationId);
      saved = false;
      if (!current()) return;
      const next = await call("inbox.read");
      if (!current()) return;
      updateInbox(next);
      if (!next.approvals?.some((item:any) => item.id === a.id) && !next.recentApprovals?.some((item:any) => item.id === a.id)) finishAttention(a.id);
    } catch (e) {
      if (saved && sameSession() && await confirmApprovalNotGranted(
        errorText(e), computer.allowApprovals, operationId, id => call("operations.get", {operationId:id}),
      ) && sameSession()) {
        const restricted = { ...computer, allowApprovals: false };
        computerRef.current = restricted;
        setComputer(restricted);
        setError("");
        void saveComputer(restricted).catch(() => {});
        await clearPending(computer, operationId).catch(tell);
        return;
      }
      if (e instanceof MobileWriteRefused && !e.sent && saved)
        await clearPending(computer, operationId).catch(() => {});
      if (current() && !needsMobileReceipt(errorText(e))) tell(e);
    } finally {
      if (current()) await getPending(computer);
      deciding.current = false;
      setBusy(false);
    }
  };
  const markSeen = useRef(({ viewableItems }: any) => {
    const id = roomRef.current?.roomId;
    if (!id) return;
    const rows = viewableItems.filter((v:any) => v.item?.roomId === id &&
      Number.isSafeInteger(v.item.roomSequence) && v.item.roomSequence > 0);
    const last = messagesRef.current.at(-1);
    setVisibleTail(last && rows.some((v:any) => v.item.messageId === last.messageId) ? last.messageId : undefined);
    if (!rows.length || !active.current || !connection.current?.isReady || writeGate.current.locked) return;
    void call("messages.seen", {
      operationId: uid(), roomId:id, sequences:rows.map((v:any) => v.item.roomSequence),
    }).catch(() => {});
  }).current;
  const readVisibleTail = useEffectEvent(async () => {
    const scope = visit.current, transport = connection.current;
    if (!scope || !room || !transport?.isReady || !active.current || writeGate.current.locked ||
        !roomHistoryChecked.current || !followLatest.current || !visibleTail || visibleTail !== verifiedTail) return;
    const request = scope.read(room, messagesRef.current.at(-1), visibleTail);
    if (!request) return;
    const operationId = uid();
    try {
      const receipt = await call("rooms.organize", { ...request, operationId });
      scope.confirm(receipt);
    } catch {
      // Passive reads must not replace a user decision or replay a stale write.
      if (connection.current !== transport || !transport.isReady || writeGate.current.locked) return;
      const receipt = await call("operations.get", { operationId }).catch(() => undefined);
      if (receipt?.status === "completed" && receipt.result) scope.confirm(receipt.result);
    } finally {
      if (connection.current === transport && !roomRef.current) {
        refreshRoster.current = true;
        nextSync.current = 0;
      }
    }
  });
  const readingChat = foreground && latest && !offline && !writesLocked && !catchingUp &&
    tab === "会话" && !preview && !toolPanel && !pairing && !scan && !attachmentMenu &&
    !dialogView && !trigger && !voiceRoom && historyState === "ready";
  // FlatList can report visibility behind a modal or while displaying cache.
  // Count only foreground viewing time after the live transcript catches up.
  const readingSince = useRef(0);
  useEffect(() => {
    if (offline) setVerifiedTail(undefined);
  }, [offline]);
  useEffect(() => {
    readingSince.current = Date.now();
  }, [readingChat, verifiedTail, room?.roomId]);
  useEffect(() => {
    if (!readingChat || !visibleTail || visibleTail !== verifiedTail) return;
    const remaining = Math.max(0, viewability.minimumViewTime - (Date.now() - readingSince.current));
    const timer = setTimeout(() => void readVisibleTail(), remaining);
    return () => clearTimeout(timer);
  }, [readingChat, visibleTail, verifiedTail, room?.roomId, viewability]);
  const button = (
    label: string,
    onPress: () => void,
    icon?: React.ReactNode,
    disabled = false,
    accessibleName = label,
  ) => (
    <TouchButton
      accessibilityRole="button"
      accessibilityHint={label === "图片" ? "长按可粘贴剪贴板图片" : undefined}
      onLongPress={label === "图片" ? () => void paste() : undefined}
      accessibilityLabel={accessibleName}
      disabled={disabled}
      onPress={onPress}
      style={[
        s.button,
        { borderColor: colors.line, opacity: disabled ? 0.45 : 1 },
      ]}
    >
      {icon}
      <Text style={{ color: colors.text, fontSize: 14, flexShrink: 1, textAlign: "center" }}>{label}</Text>
    </TouchButton>
  );
  const attentionItems = useMemo(() => [
    ...(inbox?.approvals ?? []).map((item:any) => ({ item, kind:"approval" as const })),
    ...(inbox?.questions ?? []).map((item:any) => ({ item, kind:"question" as const })),
  ].sort((a,b) => attentionDeadline(a.item.expiresAt) - attentionDeadline(b.item.expiresAt)), [inbox]);
  const awaitingDecision = (id:string) => uncertain.find(item => item.method === "approvals.decide" && item.input?.id === id);
  const inboxItems = attentionItems.filter(({item}) => !awaitingDecision(item.id));
  const notices = useMemo(()=>inboxNotices(inbox,uncertain),[inbox,uncertain]);
  const allNotices = [...inboxItems,...notices];
  const unreadReceipts = allNotices.flatMap(({item})=>item.inbox&&!item.inbox.read?[item.inbox as InboxReceipt]:[]);
  const newAttention = unreadReceipts.length;
  const showItem = (item:{inbox?:InboxReceipt})=>inboxFilter!=="记录"&&(inboxFilter!=="未读"||!item.inbox?.read);
  const visibleNeeds = inboxItems.filter(({item})=>showItem(item));
  const visibleNotices = notices.filter(entry=>entry.kind==="job"&&entry.history?
    inboxFilter==="记录"||inboxFilter==="全部"||inboxFilter==="未读"&&!entry.item.inbox?.read:showItem(entry.item));
  const recentReceipts = (inboxFilter==="记录"||inboxFilter==="全部")?inbox?.recentApprovals??[]:[];
  const marking = useRef(new Set<string>());
  const [markBusy,setMarkBusy]=useState(false);
  const pendingCard = (item: PendingOperation) => {
    const original = item.method === "approvals.decide" && attentionItems.find(entry => entry.item.id === item.input?.id);
    const source = rooms.find(row => row.roomId === (item.sourceRoomId ?? item.input?.roomId)) ||
      (original ? sourceRoom(original.item) : undefined);
    const target = source ? roomTitle(source) : item.targetName;
    const requested = pendingDecision(item);
    const summary = item.method==="tasks.review" && item.input?.taskRef
      ? "验收任务 " + item.input.taskRef.slice(-8).toUpperCase() + " · 第 " + item.input.expectedRevision + " 版"
      : item.method==="notes.save" && item.input?.expectedRevision!==undefined
      ? "基于第 " + item.input.expectedRevision + " 版保存"
      : original && !attentionSelection && pendingApprovalSummary(item,original.item);
    return <View key={item.operationId} style={[s.card,{backgroundColor:colors.panel,borderColor:colors.line}]}>
      <Text style={[s.title,{color:colors.text}]}>{pendingTitle(item)}{target ? " · " + annotateApprovalText(target) : ""}</Text>
      <Text style={[s.caption,{color:colors.muted,marginTop:6}]}>
        {requested && "已选择" + requested + " · "}{new Date(item.createdAt).toLocaleString("zh-CN")} · {pendingReference(item)}
      </Text>
      {!!summary && <Text style={{color:colors.text,marginTop:6}} numberOfLines={4}>{summary}</Text>}
      <View style={s.actions}>
        {button("核对结果",()=>void checkSend(item),undefined,busy||offline||writesLocked)}
        {original && !attentionSelection && button("查看审批",()=>openAttention(original))}
        {source && !attentionSelection && button("原会话",()=>openInboxRoom(source.roomId))}
      </View>
    </View>;
  };
  const attentionItem = attentionItems.find(({item,kind}) =>
    item.id === attentionSelection?.id && kind === attentionSelection?.kind);
  const selectedReceipt=attentionSelection?.kind==="approval"&&!attentionItem
    ? inbox?.recentApprovals?.find((item:any)=>item.id===attentionSelection.id) : undefined;
  const receipt=selectedReceipt?approvalReceiptSummary(selectedReceipt):undefined;
  const receiptRoomId=selectedReceipt?.workJobId&&selectedReceipt?.rootSourceRoomId?
    selectedReceipt.rootSourceRoomId:selectedReceipt?.sourceRoomId??selectedReceipt?.roomId;
  const receiptJobId=selectedReceipt?.workJobId??selectedReceipt?.jobId;
  const waitingForExecution = selectedReceipt?.status === "allowed" &&
    ["allowed","executing"].includes(selectedReceipt.execution) ? selectedReceipt.id : undefined;
  useEffect(() => {
    if (!waitingForExecution || offline || writesLocked) return;
    watchUntil.current.decision = Date.now()+5000;
    nextSync.current = Math.min(nextSync.current,Date.now()+750);
    return () => { watchUntil.current.decision = 0; };
  }, [waitingForExecution,offline,writesLocked]);
  const approvalDescription=(item:any)=>{
    const card=mobileApprovalCard(item);
    return toolApprovalSummary(card.toolName,card.parameters);
  };
  const attentionTitle = ({item,kind}:typeof attentionItems[number]) =>
    kind === "question" ? item.question : approvalDescription(item).summary;
  const sourceRoom = (item:any) => rooms.find(row => row.roomId === item.sourceRoomId) ??
    rooms.find(row => row.roomId === item.roomId);
  const attentionSource = (item:any) => {
    const source = sourceRoom(item);
    return Array.from(new Set([source && roomTitle(source), botById.get(item.botId)?.name?.replace(/ · KTeam .+$/, "")]))
      .filter(Boolean).map(annotateApprovalText).join(" · ");
  };
  const approvalContext = (item:any) => (
    <Text style={[s.caption, {color:colors.muted, marginVertical:5}]}>
      {[attentionSource(item), approvalReference(item)].filter(Boolean).join(" · ")}
    </Text>
  );
  const approvalListContext = (item:any) => {
    const command = approvalCommand(item.toolName,item.display);
    return <>
      {command && <Text numberOfLines={2} style={{color:colors.text,marginTop:5}}>{annotateApprovalText(command)}</Text>}
      {approvalContext(item)}
    </>;
  };
  const commandPreview = (command?:string) => command && (
    <View style={[s.commandPreview, {backgroundColor:colors.bg}]}>
      <Text style={[s.caption, {color:colors.muted}]}>命令</Text>
      <Text selectable style={{color:colors.text,fontSize:14,lineHeight:21,fontFamily:Platform.OS==="ios"?"Menlo":"monospace"}}>
        {annotateApprovalText(command)}
      </Text>
    </View>
  );
  const markNotices = async (items:InboxReceipt[],action:"read"|"unread") => {
    const transport = connection.current;
    if (!transport?.isReady || offline || writesLocked || !items.length) return;
    const keys=items.map(item=>item.kind+":"+item.id);
    if (keys.some(key=>marking.current.has(key))) return;
    keys.forEach(key=>marking.current.add(key));
    setMarkBusy(true);
    try {
      await call("inbox.change",{operationId:uid(),action,items});
      if (transport === connection.current) {
        const result = await call("inbox.read");
        if (transport===connection.current) updateInbox(result);
      }
    } catch (error) {
      if (transport!==connection.current) return;
      setError(errorText(error)==="inbox_changed"?"待办有更新，请在刷新后重新标记。":"未能核对已读状态，请刷新待办。");
      void refresh();
    } finally {
      keys.forEach(key=>marking.current.delete(key));
      setMarkBusy(marking.current.size>0);
    }
  };
  const readControl = (entry?:InboxReceipt) => entry && <View style={{flexDirection:"row",alignItems:"center",justifyContent:"space-between"}}>
    <Text style={[s.caption,{color:entry.read?colors.muted:colors.green}]}>{entry.read?"已读":"●  未读"}</Text>
    <TouchButton accessibilityRole="button" disabled={offline||writesLocked||markBusy} style={{minHeight:44,justifyContent:"center",opacity:offline||writesLocked||markBusy?.5:1}}
      onPress={()=>void markNotices([entry],entry.read?"unread":"read")}>
      <Text style={{color:colors.green}}>标为{entry.read?"未读":"已读"}</Text>
    </TouchButton>
  </View>;
  const openAttention = ({item,kind}:typeof attentionItems[number]) => {
    setAttentionSelection({id:item.id,kind});
    if (item.inbox&&!item.inbox.read) void markNotices([item.inbox],"read");
  };
  const openNotice = ({item,kind}:typeof notices[number],fromSearch=false) => {
    const source=sourceRoom(item);
    if (!source) return;
    if (item.inbox&&!item.inbox.read) void markNotices([item.inbox],"read");
    if (fromSearch) openRoom(source);
    else openInboxRoom(source.roomId);
    if (kind==="job"&&!offline&&!writesLocked) openWork(source.roomId,item.id);
  };
  const previewFiles: any[] = preview?.siblings ??
    (preview?.roomId ? files.filter(file => file.roomId === preview.roomId) : []);
  const previewIndex = previewFiles.findIndex((file) => (file.toolCallId ?? file.id) === preview?.toolCallId);
  const diffKey = diff?.view && preview?.roomId && JSON.stringify([computer?.credentialId,preview.roomId,preview.toolCallId,diff.view.sha256]);
  const reversedMessages = useMemo(() => [...messages].reverse(), [messages]);
  const messageById = useMemo(()=>new Map(messages.map(item=>[item.messageId,item])),[messages]);
  const searchAuthor = useCallback((message:any) => message.sender.kind==="user"?"我":
    botById.get(message.sender.logicalAgentId)?.name?.replace(/ · KTeam .+$/,"") ?? (room?.kind==="assistant"?"小K助理":"成员"),
    [botById,room?.kind]);
  const replyTo = (message:any) => {
    if (!draftReady || !room || roomRef.current?.roomId!==room.roomId || message.roomId!==room.roomId) return;
    setReply(message);
    setAttachmentMenu(false);
    if (toolPanel) {
      focusQuotedDraft.current={roomId:room.roomId,credentialId:computer?.credentialId};
      setToolPanel(undefined);
    } else composer.current?.focus();
  };
  const focusTarget = useRef<{roomId:string;messageId:string;attempts:number;restoreLatest:boolean}|undefined>(undefined);
  const closeTrigger=()=>{
    const target=focusTarget.current;
    focusTarget.current=undefined;
    setTrigger(undefined);
    if(!target?.restoreLatest||target.roomId!==roomRef.current?.roomId)return;
    followLatest.current=true;
    setReadingFrom(undefined);
    setLatest(true);
    requestAnimationFrame(()=>{
      if(!focusTarget.current&&target.roomId===roomRef.current?.roomId)
        list.current?.scrollToOffset({offset:0,animated:false});
    });
  };
  const locateMessage = useCallback(() => {
    const target=focusTarget.current;
    if (!target || roomRef.current?.roomId!==target.roomId) return;
    const source=messagesRef.current;
    const index=source.findIndex(row=>row.messageId===target.messageId);
    if (index<0) return;
    list.current?.scrollToIndex({index:source.length-index-1,viewPosition:0.5,animated:false});
  },[]);
  const locate = (messageId:string,label="搜索结果") => {
    if (!room || roomRef.current?.roomId!==room.roomId) return;
    Keyboard.dismiss();
    setToolPanel(undefined);
    const target={roomId:room.roomId,messageId};
    setTrigger({...target,label});
    const restoreLatest=focusTarget.current?.restoreLatest??followLatest.current;
    followLatest.current=false;
    followAfterLayout.current=false;
    focusTarget.current={...target,attempts:0,restoreLatest};
    requestAnimationFrame(locateMessage);
  };
  const originText = (id?:string) => {
    const original = id && messageById.get(id);
    return original ? messageDisplayText(original) : undefined;
  };
  const triggerText = trigger && trigger.roomId === room?.roomId && originText(trigger.messageId);
  const workItems:WorkAttention[] = [
    ...attentionItems.map(({item}) => item),
    ...(work?.approvals ?? []).filter((item:any) => !inbox?.recentApprovals?.some((recent:any) => recent.id === item.id)),
    ...(work?.questions ?? []),
  ];
  const workAttention = (jobId:string) => workItems.find(item => attentionJobIds(item).includes(jobId));
  const workPrompt = (item:WorkAttention) => mobileWorkPrompt(item, computer?.allowApprovals !== false, !!awaitingDecision(item.id));
  const workContext = {
    originText: toolPanel?.kind === "work" && toolPanel.roomId === room?.roomId ? originText : undefined,
    attentionPrompt: (id:string) => {
      const item = workAttention(id);
      return item ? workPrompt(item) : undefined;
    },
  };
  const search = queryText.trim().toLowerCase();
  const quickNeeds = search ? inboxItems.filter(entry=>matchesQuery(search,attentionTitle(entry),attentionSource(entry.item),
    entry.kind==="approval"?approvalCommand(entry.item.toolName,entry.item.display):undefined,entry.item.id)).slice(0,8):[];
  const quickNotices = search ? notices.filter(entry=>matchesQuery(search,entry.title,entry.item.title,entry.hint,
    attentionSource(entry.item),entry.item.id)).slice(0,8):[];
  const quickReceipts:any[] = search ? (inbox?.recentApprovals??[]).filter((item:any)=>
    matchesQuery(search,approvalDescription(item).summary,attentionSource(item),approvalCommand(item.toolName,item.display),
      item.id,approvalReceiptSummary(item)?.title)).slice(0,8):[];
  const quickCount = quickNeeds.length+quickNotices.length+quickReceipts.length;
  const filteredFiles = useMemo(()=>files.filter(file=>matchesQuery(fileQuery,file.name,file.roomTitle)),[files,fileQuery]);
  const { pinnedRooms, regularRooms } = useMemo(() => {
    const filtered = visibleDirectory.filter(r => inRoomFilter(r,directoryFilter) &&
      (!search || matchesQuery(search,roomTitle(r),r.title,r.lastMessage?.text,
        r.kind==="group"?"群聊":r.kind==="assistant"?"助理":"私聊",botById.get(r.botId)?.name,
        ...(r.memberAgentIds??groupPortraits[r.roomId]?.ids??[]).map((id:string)=>botById.get(id)?.name))));
    return {
      pinnedRooms: filtered.filter(r => r.pinnedAt).sort((a,b) => a.pinnedAt.localeCompare(b.pinnedAt)),
      regularRooms: filtered.filter(r => !r.pinnedAt).sort((a,b) => Number(b.kind==="assistant")-Number(a.kind==="assistant")),
    };
  }, [visibleDirectory, search, directoryFilter, botById, groupPortraits]);
  const query = memberQuery(text, mentionCursor, tokens),
    choices = query
      ? mentionOptions.filter((m) =>
          m.name.toLowerCase().includes(query.query.toLowerCase()),
        )
      : [];
  const suggestedSkills = text.startsWith("/") && !text.includes(" ")
    ? skills.filter(k => k.name.toLowerCase().includes(text.slice(1).toLowerCase())) : [];
  const selectMention = (m: MentionMember) => {
    if (!query) return;
    const next = insertMention(text, query, m, tokens);
    setTokens(next.tokens);
    setText(next.text);
    setMentionCursor({start:next.cursor, end:next.cursor, place:true});
    composer.current?.focus();
  };
  const startScan = async () => {
    if (pairing) return;
    setPairRetry(undefined);
    setError("");
    setScanError("");
    setManualPair(false);
    setPairLink("");
    setTorch(false);
    scanConsumed.current = false;
    const granted = permission?.granted || await requestPermission().then(value => value.granted).catch(() => false);
    if (granted)
      setScan(true);
    else
      showDialog(
        "需要相机权限",
        "允许访问相机后即可扫码，也可以粘贴电脑端的配对链接。",
        [
          {
            text: "粘贴链接",
            onPress: () => {
              setManualPair(true);
              setTab("我");
            },
          },
          ...(Platform.OS === "web" ? [] : [{ text: "打开设置", onPress: () => void Linking.openSettings() }]),
          { text: "取消", style: "cancel" },
        ],
      );
  };
  const toolProps={colors,call,mutate:mutateTool,disabled:offline||writesLocked};
  const organizeRoom = (target:any) => {
    if (offline || writesLocked) return;
    const organize = (action: "pin" | "read" | "unread") => void mutateTool("rooms.organize", {
      roomId: target.roomId, action, expectedRevision: target.sidebarRevision ?? 0,
      ...(action === "pin" ? { pinned: !target.pinnedAt } : action==="read"?{throughSequence:target.lastMessage?.roomSequence??0}:{}),
    }).catch(tell).finally(() => void refresh());
    showDialog(roomTitle(target), "", [
      { text: target.pinnedAt ? "取消置顶" : "置顶", onPress: () => organize("pin") },
      { text: target.unread?"标记已读":"标记未读", onPress: () => organize(target.unread?"read":"unread") },
      { text: "取消", style: "cancel" },
    ]);
  };
  const roomMemberIds = (target: any): string[] => target.memberAgentIds ?? groupPortraits[target.roomId]?.ids ?? [];
  const roomAvatar = (target: any) => (
    target.kind === "group"
      ? <MobileGroupPortrait ids={roomMemberIds(target)} botById={botById} color={colors.muted} />
      : <MobileAvatar {...botById.get(target.botId ?? target.memberAgentIds?.[0])}
          id={target.botId ?? target.memberAgentIds?.[0] ?? target.roomId}
          name={roomTitle(target)} isAssistant={target.kind === "assistant"} />
  );
  const roomOptions = (target: any, pinned = false) => (
    <TouchButton accessibilityRole="button" accessibilityLabel={`${roomTitle(target)}的会话操作`}
      disabled={offline || writesLocked} onPress={() => organizeRoom(target)}
      style={[s.iconControl, pinned && s.pinnedOptions, { opacity: offline || writesLocked ? 0.45 : 1 }]}>
      <MoreHorizontal size={21} color={colors.muted} />
    </TouchButton>
  );
  const pendingRoom = uncertain.filter((v) => (isMessageOperation(v) || isAttachmentEdit(v)) && v.input?.roomId === room?.roomId);
  const attachmentsLocked = !draftReady || busy || offline || writesLocked || pendingRoom.length > 0;
  const removeUpload = (file: DraftUpload) => {
    if (attachmentsLocked || file.issue === "busy" || editingAttachment.current || !stillEditing()) return;
    if (file.issue) {
      setUploads(rows => rows.filter(row => row.id !== file.id));
      if (computer && room && draftPhotoType(file.name)) void discardDraftPhoto(computer, room.roomId, file.id);
      return;
    }
    setBusy(true);
    setRemovingId(file.id);
    void changeAttachment(file.id).catch(tell).finally(() => {
      setRemovingId(undefined);
      setBusy(false);
    });
  };
  const progress = draftReady && readingPhoto?.key === draftGeneration + ":" + draftKey ? readingPhoto : undefined;
  const visibleUploads: DraftUpload[] = !draftReady ? [] : progress && !uploads.some(u => u.id === progress.id)
    ? [...uploads,progress] : uploads;
  const draftPhotos = visibleUploads.filter(u => progress?.id === u.id || draftPhotoType(u.name));
  const draftHandles = uploads.map(file => file.id).join(",");
  const checkUploads = !!draftHandles && !attachmentsLocked && foreground && tab === "会话" &&
    !preview && !toolPanel && !pairing && !scan && !attentionRoom;
  useEffect(() => {
    if (!checkUploads || !room?.roomId) return;
    const roomId = room.roomId;
    const uploadIds = draftHandles.split(",");
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    // Query only this phone's visible unsent handles. An older Host still
    // verifies them atomically when the user sends the message.
    const check = async () => {
      try {
        const view = await call("attachments.status", { roomId, uploadIds });
        if (!stopped && roomRef.current?.roomId === roomId)
          setUploads(previous => checkDraftUploads(previous,uploadIds,view.states));
      } catch (error) {
        if (errorText(error) === "mobile_method_forbidden") return;
      }
      if (!stopped) timer = setTimeout(check,6000);
    };
    void check();
    return () => { stopped = true; clearTimeout(timer); };
  }, [call, checkUploads, draftHandles, room?.roomId, computer?.credentialId]);
  const pendingMembers = uncertain.filter(item=>item.method==="members.create");
  const pendingGroups = uncertain.filter(item=>item.method==="groups.create");
  const voiceAllowed = !!draftKey && draftReady && foreground && !offline && !writesLocked &&
    !pendingRoom.length && !preview && !toolPanel && !pairing && !scan && tab === "会话";
  const voiceActive = voiceAllowed && voiceRoom === draftKey;
  useEffect(() => {
    if (!voiceActive) setVoiceRoom(undefined);
  }, [voiceActive, draftKey]);
  const lengthError = messageLengthError(text, uploads.length);
  const canSend = canSubmitMessage({
    ready: draftReady, busy, offline, locked: writesLocked || uploads.some(uploadIssue), pending: pendingRoom.length,
    text, attachments: uploads.length,
  });
  const newMessages = useMemo(() => incomingCount(messages, readingFrom), [messages, readingFrom]);
  const showingTrigger = !!room && trigger?.roomId === room.roomId;
  const jumpToLatest = () => {
    focusTarget.current=undefined;
    setTrigger(undefined);
    followLatest.current=true;
    setReadingFrom(undefined);
    setLatest(true);
    list.current?.scrollToOffset({offset:0});
  };
  // Keep the selected message unobscured when inspecting a search hit or a reply.
  const latestControl = !latest && (
    <TouchButton accessibilityRole="button" onPress={jumpToLatest}
      accessibilityLabel={newMessages ? `${newMessages} 条新消息，跳到最新` : "到最新消息"}
      style={showingTrigger ? s.iconControl : [s.latest,{backgroundColor:colors.panel,borderColor:colors.line}]}>
      {!!newMessages && <Text style={{color:colors.green,fontWeight:"600"}}>
        {showingTrigger ? (newMessages > 99 ? "99+" : newMessages) : newMessages+" 条新消息"}
      </Text>}
      <ArrowDown size={showingTrigger?18:22} color={colors.text}/>
    </TouchButton>
  );
  const publishedCard = toolPanel?.kind === "published"
    ? messages.find(message => message.messageId === toolPanel.messageId)?.assistantDailyCard : undefined;
  const showInbox = (target?: {id:string; question?:string}) => {
    inboxReturnTab.current = tab === "产物" ? "产物" : "会话";
    closeAttention();
    setInboxFilter("全部");
    if (target) {
      setAttentionOrigin(room?.roomId);
      const entry = attentionItems.find(entry => entry.item.id === target.id);
      if (entry) openAttention(entry);
      else setAttentionSelection({id:target.id, kind:target.question ? "question" : "approval"});
    }
    setRoom(undefined);
    setTab("收件箱");
    const transport = connection.current;
    if (!offline && transport?.isReady) {
      setReadingAttention(true);
      void call("inbox.read").then(snapshot => {
        if (connection.current === transport) { updateInbox(snapshot); setInboxFailed(false); }
      }).catch(() => {
        if (connection.current === transport) setInboxFailed(true);
      }).finally(() => {
        if (connection.current === transport) setReadingAttention(false);
      });
    }
  };
  const settingsOpen = tab === "我" && !pairing;
  const inboxOpen = tab === "收件箱";
  const headerTitle = room ? (room.kind === "assistant" ? "小K助理" : room.title) :
    settingsOpen ? "设置" : inboxOpen ? "待办" : undefined;
  const assistantOpen = room?.kind === "assistant";
  const groupMembers = useMemo(() => {
    if (room?.kind !== "group") return [];
    const ids: string[] = members.length ? members.map(member => member.botId) : room.memberAgentIds ?? groupPortraits[room.roomId]?.ids ?? [];
    return [...new Set(ids)].map(id => {
      const bot = botById.get(id);
      return { ...bot, id, name: bot?.name?.replace(/ · KTeam .+$/, "") ?? "群成员" };
    });
  }, [botById, groupPortraits, members, room]);
  const liveWork = !offline && !staleWork && historyState === "ready";
  const recoveryJob = mobileRecoveryNotice(room?.roomId, work);
  const canResume = recoveryJob && work?.recovery?.canContinue && liveWork && !busy && !writesLocked;
  const confirmWork = (roomId:string,id:string,context:string,expiredApproval?:string) => {
    if(offline||busy||writesLocked)return;
    const owner=computer;
    const currentRoom=roomRef.current?.roomId;
    showDialog("继续这项工作？",context+"\n将从原工作 "+id.slice(-8).toUpperCase()+" 继续，保留原记录。",[
      { text: "取消", style: "cancel" },
      { text: "继续", onPress: () => {
        if(roomRef.current?.roomId!==currentRoom||!owner||owner.secret!==computerRef.current?.secret)return;
        setToolPanel(undefined);
        setBusy(true);
        void mutateTool("work.recover",{roomId,jobId:id,...(expiredApproval?{expiredApproval}:{})}).then(()=>{
          const target=rooms.find(row=>row.roomId===roomId);
          if(target&&currentRoom!==roomId&&roomRef.current?.roomId===currentRoom&&owner.secret===computerRef.current?.secret)openRoom(target);
        }).catch(tell).finally(()=>{
          setBusy(false);
          void refresh();
        });
      }},
    ]);
  };
  const expiredContext="确认已过期。将先核对已有结果，需要权限时会重新申请。";
  const confirmResume=()=>{
    if(!recoveryJob||!canResume||roomRef.current?.roomId!==recoveryJob.roomId)return;
    confirmWork(recoveryJob.roomId,recoveryJob.id,work?.recovery?.approvalExpired?expiredContext:
      workInterruption(recoveryJob.reason)??"请先核对已有结果。");
  };
  const allowMotion = foreground && motionAllowed;
  const liveMotion = allowMotion && liveWork && latest && !toolPanel && !preview && !pairing && !scan;
  const availableHistory = earlier !== undefined && !offline;
  const historyFooter = availableHistory ? (loadingEarlier ? (
    <View accessibilityLiveRegion="polite" style={s.historyLoading}>
      <ActivityIndicator color={colors.green} />
      <Text style={[s.caption, { color: colors.muted }]}>正在加载历史…</Text>
    </View>
  ) : earlierFailed ? button("重试加载历史", () => void loadOlder(true)) : null) : null;
  const runningJob = room && work?.jobs?.find((job: any) =>
    job.roomId === room.roomId && ["routing", "running", "stopping"].includes(job.state));
  const replyingBotId = runningJob?.activeBotId ?? runningJob?.execution?.botId ?? room?.botId;
  const replyingName = botById.get(replyingBotId)?.name ??
    (room?.kind === "assistant" ? "小K助理" : room?.kind === "direct"
      ? botById.get(members[0]?.botId)?.name ?? room.title
      : "成员");
  const feedbackInRoom = !!room && sendFeedback?.roomId === room.roomId &&
    sendFeedback?.credentialId === computer?.credentialId ? sendFeedback : undefined;
  const deliveredJob = feedbackInRoom?.phase === "sent" && work?.jobs?.find((job: any) =>
    job.roomId === feedbackInRoom.roomId && job.originId === feedbackInRoom.messageId);
  const awaitingJob = feedbackInRoom?.phase === "sent" && (!deliveredJob || deliveredJob.state === "queued");
  const replyProgress = offline ? undefined :
    feedbackInRoom?.phase === "sending" ? "正在发送…" :
      runningJob?.state === "stopping" ? "正在停止…" :
        runningJob?.state === "routing" ? "正在分派成员…" :
          runningJob?.state === "running"
            ? `${replyingName} 正在回复…`
            : awaitingJob ? "消息已发送，等待回复…" : undefined;
  const leaveRoom = () => {
    if (attachmentMenu) { setAttachmentMenu(false); return; }
    Keyboard.dismiss();
    if (attentionRoom) returnToAttention();
    else setRoom(undefined);
  };
  const roomBack = useEdgeBack(room && !preview && !toolPanel && !pairing && !scan ? leaveRoom : undefined);
  const previewBack = useEdgeBack(preview ? (diff ? closeDiff : closePreview) : undefined);
  return (
    <DialogContext.Provider value={showDialog}>
    <TouchMotion.Provider value={allowMotion}>
    <SafeAreaView {...roomBack} style={[s.safe, { backgroundColor: colors.bg }]}>
      <StatusBar style={dark ? "light" : "dark"} />
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { overflow: "hidden" }]}>
        <View style={[s.ambient, { backgroundColor: dark ? "#23443e" : "#dbefe9" }]} />
      </View>
      <GlassGroup style={[s.header, (width < 380 || assistantOpen && width < 420) && s.compactHeader, assistantOpen && s.conversationColumn]}>
        {headerTitle ? (
          <GlassSurface interactive style={s.circleControl}>
            <TouchButton
              accessibilityRole="button"
              accessibilityLabel={room ? (attentionRoom ? "返回待办详情" : "返回会话") :
                inboxOpen && attentionSelection ? attentionOrigin ? "返回原会话" : "返回待办列表" : "返回"}
              onPress={() => {
                if (room) leaveRoom();
                else if (settingsOpen) leaveSettings();
                else leaveInbox();
              }}
              style={s.iconControl}
            >
              <ArrowLeft color={colors.text} size={21} />
            </TouchButton>
          </GlassSurface>
        ) : (
          <Text style={[s.brand, { color: colors.text }]}>
            KTeam<Text style={{ color: colors.green }}>·</Text>
          </Text>
        )}
        {headerTitle ? (
            <Pressable style={[s.headerTitle,{minHeight:44}]} disabled={!room||writesLocked}
            accessibilityRole={room?"button":undefined} accessibilityLabel={room?"会话详情":undefined}
              accessibilityHint={room?headerTitle:undefined}
            onPress={()=>room&&setToolPanel({kind:"details",roomId:room.roomId})}>
            {room && width >= 360 * Math.max(1,fontScale) && room.kind !== "group" && <MobileAvatar name={headerTitle}
              id={room.botId ?? members[0]?.botId} isAssistant={assistantOpen} size={34}
              cue={runningJob?.state === "running" && liveWork ? "busy" : undefined} motion={liveMotion} />}
            <Text numberOfLines={!room ? 1 : room.kind==="group" && height>=500 && fontScale<=1.2 ? 3 : 2}
              style={[s.title, { color: colors.text, flexShrink: 1 }]}>
              {headerTitle}
            </Text>
            {room&&(width>=375||room.kind!=="assistant")&&<ChevronRight style={{flexShrink:0}} size={13} color={colors.muted}/>}
          </Pressable>
        ) : (
          <View style={{ flex: 1 }} />
        )}
        {room?.kind==="assistant"&&button("简报",()=>setToolPanel({kind:"daily",roomId:room.roomId}),undefined,offline||writesLocked)}
        {room&&button("工作",()=>showDialog(room.title,"",[
          {text:"工作记录",onPress:()=>setToolPanel({kind:"work",roomId:room.roomId})},
          {text:"会话详情与共享纪要",onPress:()=>setToolPanel({kind:"details",roomId:room.roomId})},
          {text:"成员消息往来",onPress:()=>setToolPanel({
            kind:"peers",roomId:room.roomId,
            originIds:messagesRef.current.filter(message=>message.sender.kind==="user").slice(-100).map(message=>message.messageId),
          })},
          {text:"例行任务",onPress:()=>setToolPanel({kind:"routines",roomId:room.roomId})},
          {text:"取消",style:"cancel"},
        ]),undefined,offline||writesLocked)}
        {!room && computer && !pairing && !inboxOpen && !settingsOpen && (
          <GlassSurface interactive style={s.circleControl}>
            <TouchButton
              accessibilityRole="button"
              accessibilityLabel={["待办",newAttention && newAttention+" 项未读",uncertain.length && uncertain.length+" 项待核对"].filter(Boolean).join("，")}
              onPress={() => showInbox()}
              style={s.iconControl}
            >
              <Inbox size={22} color={colors.text} />
              {(newAttention > 0 || uncertain.length > 0) && (
                <View style={[s.headerDot, { backgroundColor: colors.green, borderColor: colors.bg }]} />
              )}
            </TouchButton>
          </GlassSurface>
        )}
        {room && <GlassSurface interactive style={s.circleControl}>
          <TouchButton accessibilityLabel="搜索聊天记录" accessibilityRole="button" disabled={writesLocked}
            style={s.iconControl} onPress={()=>setToolPanel({kind:"search",roomId:room.roomId})}>
            <Search size={21} color={colors.text}/>
          </TouchButton>
        </GlassSurface>}
        {!room && !pairing && !settingsOpen && (
          <GlassSurface interactive style={s.circleControl}>
            <TouchButton
              accessibilityRole="button"
              accessibilityLabel="设置"
              accessibilityHint={computer ? status : "连接电脑和管理应用"}
              onPress={() => {
                returnView.current = { tab, room };
                setRoom(undefined);
                setTab("我");
              }}
              style={s.iconControl}
            >
              <Settings size={22} color={colors.text} />
              {computer && (
                <View style={[s.headerDot, {
                  backgroundColor: connecting || offline || writesLocked ? colors.muted : colors.green,
                  borderColor: colors.bg,
                }]} />
              )}
            </TouchButton>
          </GlassSurface>
        )}
      </GlassGroup>
      {tab === "会话" && room?.kind === "group" && (
        <MobileGroupActivity key={room.roomId} roomId={room.roomId} members={groupMembers} messages={messages}
          work={work} online={!offline} fresh={liveWork} motion={liveMotion} muted={colors.muted} accent={colors.green} panel={colors.panel} />
      )}
      {room && attentionRoom && (attentionItem||receipt) && (
        <View style={[s.attentionCard,{borderColor:colors.line,marginHorizontal:16}]}>
          <Text style={{color:colors.text,flex:1}} accessibilityRole="header">
            {attentionItem ? attentionTitle(attentionItem) : receipt?.title ?? "返回待办查看进度"}
          </Text>
          {button("返回待办",returnToAttention)}
        </View>
      )}
      {revoked && !pairing && (
        <View style={[s.connectionNotice, { backgroundColor: colors.panel, borderColor: colors.line, margin: 12 }]}>
          <Text accessibilityRole="alert" style={[s.caption, {color: colors.text, flex: 1}]}>
            电脑已撤销此设备的访问权限。如需继续使用，请在电脑上重新配对。
          </Text>
          {button("知道了", dismissRevocation)}
        </View>
      )}
      {computer && !offline && !pairing && !settingsOpen && receiptNotice && (
        <View style={[s.connectionNotice,{backgroundColor:colors.user,borderColor:colors.line,marginHorizontal:16,marginBottom:8}]}>
          <Text accessibilityLiveRegion="polite" style={[s.caption,{color:colors.text,flex:1}]}>{receiptNotice}</Text>
          {button("知道了",()=>setReceiptNotice(""))}
        </View>
      )}
      {uncertain.length > pendingRoom.length && !inboxOpen && !settingsOpen && !pairing &&
        <View style={[s.connectionNotice,{backgroundColor:colors.panel,borderColor:colors.line,marginHorizontal:16,marginBottom:8}]}>
          <Text style={{flex:1,color:colors.text}}>{pendingSummary(uncertain)}</Text>
          {button("查看待核对项",()=>showInbox())}
        </View>}
      {(error || (computer && offline)) && !pairing && (
        <View
          style={[
            s.connectionNotice,
            {
              backgroundColor: colors.panel,
              borderColor: colors.line,
              marginHorizontal: 16,
              marginVertical: 8,
            },
          ]}
        >
          <Text style={[s.caption, { color: colors.text, flex: 1 }]} accessibilityLiveRegion="polite">
            {error && computer && offline ? `${error}\n${status}` : error || status}
          </Text>
          {suspendedReconnect.current ? button("重新配对", () => void startScan()) :
            !connecting && networkAvailable.current !== false && reconnectFailures.current >= mobileReconnectLimit ? button("重新连接", reconnect) :
              error && (tab === "我" && pairRetry ? button("重试连接", () => void pair(pairRetry)) : button("关闭", () => setError("")))}
        </View>
      )}
      {tab === "会话" && !room && (
        <View style={s.roomDirectory}>
          {computer && (
            <View style={s.homeHeading}>
              <View style={[s.searchBar, { backgroundColor: colors.panel, flex: 1, paddingRight: queryText ? 4 : 16 }]}>
                <Search size={18} color={colors.muted} />
                <TextInput
                  accessibilityLabel="搜索会话"
                  placeholder="搜索会话、成员或待办"
                  placeholderTextColor={colors.muted}
                  returnKeyType="search"
                  autoCorrect={false}
                  value={queryText}
                  onChangeText={setQueryText}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    color: colors.text,
                    fontSize: 16,
                    ...(Platform.OS==="web"?{outlineColor:colors.green,borderRadius:8}:{}),
                    paddingVertical: 10,
                  }}
                />
                {!!queryText && <TouchButton accessibilityRole="button" accessibilityLabel="清空搜索"
                  style={s.iconControl} onPress={() => setQueryText("")}>
                  <X size={18} color={colors.muted} />
                </TouchButton>}
              </View>
              <TouchButton
                accessibilityRole="button"
                accessibilityLabel="新建"
                accessibilityHint="创建成员或新建群聊"
                disabled={offline || writesLocked}
                onPress={() => showDialog("发起交流", "", [
                  {text:"创建成员",onPress:()=>setToolPanel({kind:"member"})},
                  {text:"新建群聊",onPress:()=>setToolPanel({kind:"group"})},
                  {text:"取消",style:"cancel"},
                ])}
                style={[s.iconControl, s.createMember, {
                  backgroundColor: colors.user,
                  opacity: offline || writesLocked ? 0.45 : 1,
                }]}
              >
                <Plus size={25} strokeWidth={2.4} color={colors.green} />
              </TouchButton>
            </View>
          )}
          {!computer ? (
            <ScrollView contentContainerStyle={[s.welcome, height < 720 && { paddingTop: 10, paddingHorizontal: 22 }]}>
              <Text style={[s.eyebrow, { color: colors.green }]}>
                让工作，自在流动
              </Text>
              <Text style={[s.welcomeTitle, height < 720 && {fontSize: 30, lineHeight: 39}, { color: colors.text }]}>
                你的 AI 团队，{"\n"}不止在电脑上。
              </Text>
              <Text style={[s.welcomeCopy, { color: colors.muted }]}>
                继续一段对话，确认一个决定，或看看团队刚完成的作品。
              </Text>
              {height >= 720 && !revoked && <View
                style={s.pairIllustration}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
              >
                <View
                  style={[
                    s.computerSketch,
                    { backgroundColor: colors.panel, borderColor: colors.line },
                  ]}
                >
                  <View style={s.sketchDots}>
                    <View
                      style={[s.sketchDot, { backgroundColor: colors.line }]}
                    />
                    <View
                      style={[s.sketchDot, { backgroundColor: colors.line }]}
                    />
                    <View
                      style={[s.sketchDot, { backgroundColor: colors.line }]}
                    />
                  </View>
                  <Sparkles size={34} strokeWidth={1.1} color={colors.green} />
                  <Text
                    style={{
                      color: colors.text,
                      fontSize: 17,
                      fontWeight: "600",
                      marginTop: 14,
                    }}
                  >
                    KTeam
                  </Text>
                  <View
                    style={[s.sketchLine, { backgroundColor: colors.user }]}
                  />
                  <View
                    style={[
                      s.sketchLine,
                      { backgroundColor: colors.line, width: 70 },
                    ]}
                  />
                </View>
                <GlassSurface style={s.phoneSketch}>
                  <Smartphone
                    size={38}
                    strokeWidth={1.2}
                    color={colors.green}
                  />
                  <Text
                    style={{ color: colors.text, fontSize: 12, marginTop: 10 }}
                  >
                    随身同行
                  </Text>
                </GlassSurface>
              </View>}
              <TouchButton
                accessibilityRole="button"
                accessibilityLabel="扫码连接电脑"
                disabled={pairing}
                onPress={() => void startScan()}
                style={[s.primaryAction, { backgroundColor: colors.green }, (height < 720 || revoked) && {marginTop: 24}]}
              >
                <QrCode size={21} color={colors.bg} />
                <Text
                  style={{ color: colors.bg, fontSize: 17, fontWeight: "600" }}
                >
                  {pairing ? "等待电脑确认…" : "扫码连接电脑"}
                </Text>
                <ArrowUp
                  size={19}
                  color={colors.bg}
                  style={{ transform: [{ rotate: "45deg" }] }}
                />
              </TouchButton>
              <Text
                style={[
                  s.caption,
                  { color: colors.muted, textAlign: "center", marginTop: 16 },
                ]}
              >
                在电脑端打开「设置 → 手机连接」，再用手机扫码。首次连接使用同一
                Wi-Fi，电脑保持唤醒
              </Text>
              <TouchButton
                accessibilityRole="button"
                onPress={() => {
                  setManualPair(true);
                  setTab("我");
                }}
                style={{ padding: 18, alignItems: "center" }}
              >
                <Text style={{ color: colors.green, fontSize: 14 }}>
                  粘贴配对链接
                </Text>
              </TouchButton>
            </ScrollView>
          ) : (
            <>
            {directoryPlaceholder && (
              <View style={[s.directoryNotice, {backgroundColor:colors.panel}]}>
                <Text accessibilityLiveRegion="polite" style={[s.caption, { color: colors.text, flex: 1 }]}>
                  {directoryPlaceholder}
                  {!!directorySyncedAt && (offline || directoryState === "failed") &&
                    "\n上次同步 " + new Date(directorySyncedAt).toLocaleString()}
                </Text>
                {!offline && directoryState === "failed" && button("重试同步", () => {
                  setDirectoryState("loading");
                  void refresh();
                })}
              </View>
            )}
            <FlatList
              contentContainerStyle={{
                paddingHorizontal: 18,
                paddingBottom: 110,
              }}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
              ListEmptyComponent={!pinnedRooms.length && !quickCount && !directoryPlaceholder ? (
                <View style={s.historyEmpty}>
                  <Text style={{ color: colors.muted }}>{search ? "没有匹配的会话或待办" : directoryFilter!=="全部"?"暂无"+directoryFilter+"会话":"还没有可用会话"}</Text>
                  {search || directoryFilter!=="全部" ? button("显示全部会话", () => { setDirectoryFilter("全部");setQueryText(""); Keyboard.dismiss(); }) :
                    button("刷新会话", () => void refresh())}
                </View>
              ) : undefined}
              data={regularRooms}
              keyExtractor={(r) => r.roomId}
              ListHeaderComponent={<>
                {quickCount>0 && <View style={{marginBottom:8}}>
                  <Text accessibilityRole="header" style={[s.caption,{color:colors.muted,marginBottom:6}]}>待办与最近确认</Text>
                  {quickNeeds.map(entry=><TouchButton key={entry.kind+entry.item.id} accessibilityRole="button"
                    onPress={()=>{Keyboard.dismiss();showInbox(entry.item);}}
                    style={[s.card,{backgroundColor:colors.panel,borderColor:colors.line}]}>
                    <Text style={[s.title,{color:colors.text}]} numberOfLines={2}>{attentionTitle(entry)}</Text>
                    {entry.kind==="approval"?approvalListContext(entry.item):<Text style={{color:colors.muted}}>{attentionSource(entry.item)}</Text>}
                    <Text style={{color:colors.green}}>{entry.kind==="approval"?"查看审批":"查看提问"} ›</Text>
                  </TouchButton>)}
                  {quickNotices.map(entry=><TouchButton key={entry.kind+entry.item.id} accessibilityRole="button"
                    onPress={()=>{Keyboard.dismiss();if(sourceRoom(entry.item))openNotice(entry,true);else showInbox();}}
                    style={[s.card,{backgroundColor:colors.panel,borderColor:colors.line}]}>
                    <Text style={[s.title,{color:colors.text}]}>{entry.title} · {entry.item.title||attentionSource(entry.item)}</Text>
                    <Text style={{color:colors.muted}}>{entry.hint}</Text>
                  </TouchButton>)}
                  {quickReceipts.map(item=><TouchButton key={item.id} accessibilityRole="button"
                    onPress={()=>{Keyboard.dismiss();showInbox();setAttentionSelection({kind:"approval",id:item.id});}}
                    style={[s.card,{backgroundColor:colors.panel,borderColor:colors.line}]}>
                    <Text style={[s.title,{color:colors.text}]}>{approvalReceiptSummary(item)?.title} · {approvalDescription(item).summary}</Text>
                    {approvalListContext(item)}
                  </TouchButton>)}
                </View>}
                {(visibleDirectory.length>1 || directoryFilter!=="全部" || visibleDirectory[0]?.pinnedAt || visibleDirectory[0]?.unread) &&
                  <Choices options={["全部","未读","置顶","群聊"] as const} value={directoryFilter} onChange={setDirectoryFilter} colors={colors}/>}
                {pinnedRooms.length>0 && (
                <View style={s.pinnedSection}>
                  <Text accessibilityRole="header" style={[s.caption, { color: colors.muted }]}>置顶</Text>
                  <View style={s.pinnedGrid}>
                    {pinnedRooms.map(r => (
                      <View key={r.roomId} style={[s.pinnedCell, { width: width >= 700 ? "20%" : "33.333%" }]}>
                        <View style={[s.pinnedCard, { backgroundColor: colors.panel }]}>
                          <TouchButton respond unstable_pressDelay={40} accessibilityRole="button" accessibilityLabel={roomTitle(r)}
                            accessibilityHint={["置顶", r.unread && "未读", r.kind === "group" && roomMemberIds(r).length > 0 &&
                              `${roomMemberIds(r).length} 位 Bot`].filter(Boolean).join("，")}
                            onPress={() => openRoom(r)} onLongPress={() => organizeRoom(r)} style={s.pinnedTarget}>
                            {roomAvatar(r)}
                            <Text numberOfLines={2} style={[s.caption, { color: colors.text, textAlign: "center" }]}>{roomTitle(r)}</Text>
                          </TouchButton>
                          {r.unread && <View style={[s.dot, s.pinnedUnread, { backgroundColor: colors.green }]} />}
                          {roomOptions(r, true)}
                        </View>
                      </View>
                    ))}
                  </View>
                </View>
              )}</>}
              refreshControl={
                <RefreshControl
                  refreshing={!offline && directoryState === "loading"}
                  onRefresh={() => void refresh()}
                  tintColor={colors.green}
                />
              }
              renderItem={({ item: r }) => (
                <View style={[s.roomCard, r.kind === "assistant" && s.assistantRow, { backgroundColor: colors.panel }]}>
                 <TouchButton respond unstable_pressDelay={40}
                  accessibilityRole="button"
                  accessibilityHint={r.unread ? "未读" : undefined}
                  onPress={() => openRoom(r)}
                  onLongPress={() => organizeRoom(r)}
                  accessibilityActions={[{ name: "organize", label: "会话选项" }]}
                  onAccessibilityAction={event => { if (event.nativeEvent.actionName === "organize") organizeRoom(r); }}
                  style={s.roomTarget}
                >
                  {roomAvatar(r)}
                  <View style={{ flex: 1 }}>
                    <Text style={[s.title, { color: colors.text }]}>
                      {roomTitle(r)}
                    </Text>
                    {(r.kind !== "assistant" || (!!r.lastMessage &&
                      !(r.lastMessage.roomSequence === 1 && r.lastMessage.sender?.kind === "agent"))) && (
                      <Text numberOfLines={2} style={[s.caption, { color: colors.muted }]}>
                        {r.lastMessage?.text ?? "开始对话"}
                      </Text>
                    )}
                  </View>
                  {r.unread && (
                    <View style={[s.dot, { backgroundColor: colors.green }]} />
                  )}
                 </TouchButton>
                 {roomOptions(r)}
                </View>
              )}
            />
            </>
          )}
        </View>
      )}
      {tab === "会话" && room && (staleWork || catchingUp) && (
        <View accessibilityRole="alert" style={[s.conversationNotice, assistantOpen && s.conversationColumn]}>
          {staleWork && <Text style={{ color: colors.muted }}>工作状态暂时无法更新，当前显示上次读取的状态。</Text>}
          {catchingUp && <Text style={{ color: colors.muted }}>正在补齐离线期间的消息。</Text>}
        </View>
      )}
      {tab === "会话" && room && <View style={assistantOpen && s.conversationColumn}><ActiveConversationWork key={room.roomId} roomId={room.roomId}
        jobs={work?.jobs??[]} attention={workItems} prompt={workPrompt} bots={bots} button={button} colors={colors}
        disabled={offline||writesLocked||busy} onOpen={id=>openWork(room.roomId,id)}
        onAttention={item => showInbox(item)}
        onAppend={(jobId,independent)=>setToolPanel({kind:"append",roomId:room.roomId,jobId,independent})}
        onStop={jobId=>void mutateTool("work.stopJob",{roomId:room.roomId,jobId}).then(()=>refresh()).catch(tell)}/></View>}
      {tab === "会话" && room && trigger && showingTrigger && (
        <View style={[s.pending, { backgroundColor: colors.user }, assistantOpen && s.conversationColumn]}>
          <TouchButton accessibilityRole="button" accessibilityLabel={"查看"+(trigger.label??"触发消息")} style={{flex:1,minWidth:0}}
            onPress={() => triggerText ? showDialog(trigger.label ?? "触发消息", triggerText) :
              void openReferencedMessage(room.roomId,{roomId:trigger.roomId,messageId:trigger.messageId})}>
            <Text style={[s.caption,{color:colors.green}]}>{trigger.label??"触发消息"}</Text>
            <Text numberOfLines={2} style={{color:colors.text}}>{triggerText || "查看原消息"}</Text>
          </TouchButton>
          {latestControl}
          <TouchButton accessibilityLabel={"关闭"+(trigger.label??"触发消息")} accessibilityRole="button" style={s.iconControl} onPress={closeTrigger}>
            <X size={18} color={colors.text}/>
          </TouchButton>
        </View>
      )}
      {tab === "会话" && room && (
        <KeyboardAvoidingView
          style={[s.conversationBody, assistantOpen && s.conversationColumn]}
          behavior={Platform.OS === "ios" ? "padding" : "height"}
        >
          <View style={{ flex: 1 }}>
            <FlatList
              key={room.roomId}
              ref={list}
              data={reversedMessages}
              initialNumToRender={12}
              maxToRenderPerBatch={6}
              windowSize={7}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
              scrollEventThrottle={64}
              inverted
              keyExtractor={(m) => m.messageId}
              ListFooterComponent={messages.length ? historyFooter ?? undefined : undefined}
              ListEmptyComponent={
                <View style={s.historyEmpty}>
                  {(!roomCacheReady || historyState === "loading" && !offline) && <ActivityIndicator color={colors.green} />}
                  <Text style={{ color: colors.muted, textAlign: "center" }}>
                    {mobileHistoryPlaceholder({ cacheReady: roomCacheReady, offline, historyState, availableHistory: !!availableHistory })}
                  </Text>
                  {historyFooter ?? (historyState === "failed" && !offline ? button("重试", () => {
                    setHistoryState("loading");
                    void refresh();
                  }) : null)}
                </View>
              }
              onScrollBeginDrag={(event) => {
                setAttachmentMenu(false);
                if(focusTarget.current)focusTarget.current.restoreLatest=false;
                followAfterLayout.current = false;
                historyDrag.current = true;
                loadNearHistoryEdge(event.nativeEvent);
              }}
              onScroll={(e) => {
                const { contentOffset } = e.nativeEvent;
                const nearBottom = contentOffset.y < 32;
                if (nearBottom !== followLatest.current) {
                  setReadingFrom(nearBottom ? undefined : messagesRef.current.at(-1)?.roomSequence);
                }
                followLatest.current = nearBottom;
                setLatest(followLatest.current);
                loadNearHistoryEdge(e.nativeEvent);
              }}
              onContentSizeChange={() => {
                if (followAfterLayout.current) {
                  followAfterLayout.current = false;
                  list.current?.scrollToOffset({ offset: 0, animated: false });
                }
              }}
              onScrollToIndexFailed={info=>{
                const target=focusTarget.current;
                if (!target || target.attempts++>=3 || target.roomId!==room.roomId) return;
                list.current?.scrollToOffset({offset:info.averageItemLength*info.index,animated:false});
                setTimeout(()=>{if(focusTarget.current===target)locateMessage();},120);
              }}
              onViewableItemsChanged={markSeen}
              viewabilityConfig={viewability}
              maintainVisibleContentPosition={{
                minIndexForVisible: 0,
                autoscrollToTopThreshold: 32,
              }}
              contentContainerStyle={[s.timeline, !messages.length && s.emptyTimeline]}
              renderItem={({ item: m }) => (
                <MessageRow
                  message={m}
                  highlighted={trigger?.roomId===room.roomId&&trigger?.messageId===m.messageId}
                  assistant={assistantOpen}
                  work={work}
                  author={botById.get(m.sender.logicalAgentId)}
                  colors={colors}
                  onActions={(message:any,jobId?:string)=>{
                    if(roomRef.current?.roomId!==room.roomId||writesLocked)return;
                    Keyboard.dismiss();
                    setToolPanel({kind:"message",roomId:room.roomId,messageId:message.messageId,jobId});
                  }}
                  mark={messageMarks.find(item=>item.messageId===m.messageId)}
                  quote={originText(m.replyToMessageId)}
                  onQuoted={(id:string)=>messageById.has(id)?locate(id,"回复原文"):
                    offline?showDialog("原消息未缓存","联网后可查看原文。"):void openReferencedMessage(room.roomId,{roomId:room.roomId,messageId:id})}
                  onFile={viewFile}
                  onAsset={openAsset}
                  readAsset={readAsset}
                  offline={offline}
                  onWork={openWork}
                  onReference={openReferencedMessage}
                  onBrief={(message:any)=>setToolPanel({kind:"published",roomId:room.roomId,messageId:message.messageId})}
                  onCalendarDraft={(message:any)=>{
                    const draft=message.assistantDailyCard?.calendarCheckDraft;
                    if(room.kind==="assistant"&&draftReady&&draft)
                      setText(value=>value.split("\n\n").includes(draft)?value:[value,draft].filter(Boolean).join("\n\n"));
                  }}
                  onAnswerOrigin={(receipt:any)=>{
                    const source=rooms.find(candidate=>candidate.roomId===receipt.sourceRoomId);
                    if(source&&!offline&&!writesLocked){openRoom(source);openWork(source.roomId,receipt.jobId);}
                  }}
                  directReceipt={room.kind==="direct"&&m.sender.kind==="user"&&work?.connection&&m.messageId===work.connection.pendingOriginId&&
                    isSessionAgentSource(work.connection.driver)&&Date.parse(m.createdAt)>=work.connection.connectedAt
                    ? work.connection.pendingPickedUp ? "收件端已取件，等待回复" : "消息已发送，等待取件"
                    : undefined}
                  onStarter={room.kind==="direct"&&messages.length===1&&m.roomSequence===1&&draftReady&&!text
                    ? (starter:string)=>{setText(starter);composer.current?.focus();}
                    : undefined}
                />
              )}
            />
            {!showingTrigger && latestControl}
          </View>
          {(() => {
            const notice = currentModelFailure(room.roomId, work?.jobs ?? []);
            const failure = notice?.failure;
            const modelMessage = failure && modelFailureMessage(failure.code, failure.phase, failure.causeCode);
            const job = notice?.job ?? recoveryJob;
            if (!job) return null;
            const member = botById.get(failure?.botId)?.name ?? "成员";
            return (
              <View
                style={[
                  s.card,
                  {
                    backgroundColor: colors.panel,
                    borderColor: colors.line,
                    marginHorizontal: 16,
                  },
                ]}
              >
                <Text style={{ color: colors.text }}>{modelMessage?.title ?? "本次工作未完成"}</Text>
                <Text
                  accessibilityLiveRegion="polite"
                  style={[s.caption, { color: colors.muted, marginTop: 6 }]}
                >
                  {recoveryJob && !modelMessage && work?.recovery?.memberApprovalExpired
                    ? "成员审批已超时并取消。继续后将核对剩余工作，需要权限时会重新申请。"
                    : recoveryJob && !modelMessage && work?.recovery?.approvalExpired ? expiredContext
                    : failure && modelMessage
                    ? `${member}${failure.model ? " · " + failure.model : ""}：${modelMessage.reason}${failure.httpStatus ? "（HTTP " + failure.httpStatus + "）" : ""}。`
                    : workInterruption(recoveryJob?.reason) ?? names[recoveryJob?.reason ?? ""] ?? "电脑上的执行已停止或结果待核对。"}
                </Text>
                {modelMessage && (
                  <Text style={[s.caption, { color: colors.muted, marginTop: 6 }]}>
                    {modelMessage.guidance}
                    {failure?.httpStatus === 429 && "也可在电脑上为该成员更换模型。"}
                  </Text>
                )}
                <View style={s.actions}>
                  {button("工作详情", () => openWork(room.roomId, job.id), undefined, offline || writesLocked)}
                  {recoveryJob?.id===job.id && work?.recovery?.canContinue &&
                    button("继续这项工作",confirmResume,undefined,!canResume)}
                </View>
              </View>
            );
          })()}
          {lengthError && <View style={[s.pending,{backgroundColor:colors.user}]}>
            <Text accessibilityRole="alert" style={{flex:1,color:colors.text}}>{lengthError}</Text>
          </View>}
          {pendingRoom.map((p) => (
            <View
              key={p.operationId}
              style={[s.pending, { backgroundColor: colors.user }]}
            >
              <Text style={{ color: colors.text, flex: 1 }}>
                {isAttachmentEdit(p) ? pendingTitle(p) : "上一条消息"}待核对 · {p.operationId.slice(-8).toUpperCase()}
              </Text>
              {button("核对", () => void checkSend(p), undefined, busy||offline||writesLocked)}
            </View>
          ))}
          {reply && (
            <View style={s.pending}>
              <Text numberOfLines={1} style={{ flex: 1, color: colors.muted }}>
                回复：{messageDisplayText(reply)}
              </Text>
              {button(
                "取消引用",
                () => setReply(undefined),
                <X size={15} color={colors.muted} />,
              )}
            </View>
          )}
          {!!visibleUploads.length && computer && <ScrollView ref={photoStrip} horizontal keyboardShouldPersistTaps="handled"
            onContentSizeChange={() => { if (progress) photoStrip.current?.scrollToEnd({animated:motionAllowed}); }}
            style={{ flexGrow: 0 }} contentContainerStyle={{ paddingHorizontal: 10, alignItems:"center" }}>
            {visibleUploads.map(u => draftPhotos.includes(u) ?
              <DraftPhoto key={draftKey + ":" + u.id} id={u.id} computer={computer} roomId={room.roomId} colors={colors}
                position={draftPhotos.indexOf(u) + 1} guard={roomCacheGuard} issue={uploadIssue(u)} progress={progress?.id === u.id ? progress : undefined}
                locked={attachmentsLocked || u.issue === "busy"} removing={removingId === u.id} onRemove={() => removeUpload(u)}/> :
              <View key={u.id} style={[s.pending, { maxWidth: width * 0.85 }, u.issue && { backgroundColor: colors.user, borderRadius: 18 }]}>
                <FileText size={16} color={colors.green} style={{ flexShrink: 0 }} />
                <View style={{ flexShrink: 1, minWidth: 0 }}>
                  <FileLabel name={u.name} color={colors.text} />
                  {!!u.issue && <Text accessibilityRole="alert" style={[s.caption,{color:colors.text}]}>
                    {uploadIssue(u)}
                  </Text>}
                </View>
                {button(u.issue && u.issue !== "busy" ? "移出草稿" : "移除", () => removeUpload(u),
                  undefined, attachmentsLocked || u.issue === "busy", (u.issue ? "移出草稿 " : "移除附件 ") + u.name)}
              </View>
            )}
          </ScrollView>}
          {text.startsWith("/")&&("plugin".startsWith(text.slice(1).trim().toLowerCase())||isPluginCommand(text))&&
            <View style={s.pending}>{button("/plugin · 插件命令",()=>setToolPanel({kind:"commands",roomId:room.roomId}),undefined,offline||writesLocked)}</View>}
          {!attachmentMenu && (suggestedSkills.length > 0 || choices.length > 0) && (
            <ScrollView keyboardShouldPersistTaps="handled" style={[
              s.mentions, { maxHeight: Math.min(176, height * 0.32, Math.max(104, height * 0.18)),
                backgroundColor: colors.panel, borderColor: colors.line },
            ]}>
              {suggestedSkills.map(k => (
                <TouchButton accessibilityRole="button" key={k.name} style={s.mention}
                  onPress={() => { setText("/" + k.name + " "); composer.current?.focus(); }}>
                  <Text style={{ color: colors.text }}>/{k.name}</Text>
                  <Text numberOfLines={1} style={{ color: colors.muted, fontSize: 12 }}>{k.description}</Text>
                </TouchButton>
              ))}
              {choices.map(m => (
                <TouchButton accessibilityRole="button" key={m.address} style={s.mention}
                  onPress={() => selectMention(m)}>
                  <Text style={{ color: colors.text }}>@ {m.name}</Text>
                </TouchButton>
              ))}
            </ScrollView>
          )}
          {attachmentMenu && (
            <View
              style={[s.attachmentActions, { backgroundColor: colors.panel }]}
            >
              <Text style={[s.caption, { width: "100%", color: colors.muted }]}>
                已选 {uploads.length}/4 份 · 单份最多 4 MB{uploads.length >= 4 ? "，请先移除一份" : ""}
              </Text>
              {button(
                "照片",
                () => {
                  setAttachmentMenu(false);
                  void chooseImage();
                },
                <ImagePlus size={20} color={colors.green} />,
                attachmentsLocked || uploads.length >= 4,
              )}
              {button(
                "文件",
                () => {
                  setAttachmentMenu(false);
                  void chooseFile();
                },
                <Paperclip size={20} color={colors.green} />,
                attachmentsLocked || uploads.length >= 4,
              )}
              {button(
                "粘贴图片",
                () => {
                  setAttachmentMenu(false);
                  void paste();
                },
                undefined,
                attachmentsLocked || uploads.length >= 4,
              )}
            </View>
          )}
          {replyProgress && (
            <View accessibilityLiveRegion="polite" style={s.replyProgress}>
              {runningJob?.state === "running" && replyingBotId
                ? <MobileAvatar id={replyingBotId} name={replyingName} size={22} cue="busy" motion={liveMotion} />
                : <ActivityIndicator size="small" color={colors.green} />}
              <Text style={[s.caption, { color: colors.muted }]}>{replyProgress}</Text>
            </View>
          )}
          {voiceActive ? <VoiceConversation key={draftKey} roomId={room.roomId} messages={messages}
            jobs={work?.jobs ?? []} colors={colors} call={call} end={() => setVoiceRoom(undefined)}
            submit={(text, active) => send({ text, active })} /> : <GlassSurface style={s.composer}>
            <TouchButton
              accessibilityRole="button"
              accessibilityLabel={attachmentMenu ? "收起附件菜单" : "添加图片或文件"}
              disabled={!attachmentMenu && attachmentsLocked}
              accessibilityState={{ expanded: attachmentMenu }}
              onPress={() => { Keyboard.dismiss(); setAttachmentMenu(value => !value); }}
              style={[s.iconControl, { opacity: !attachmentMenu && attachmentsLocked ? 0.45 : 1 }]}
            >
              {attachmentMenu ? <X size={22} color={colors.green} /> : <Plus size={22} color={colors.text} />}
            </TouchButton>
            <TouchButton
              accessibilityRole="button"
              accessibilityLabel="引用其他会话"
              disabled={!draftReady || offline || writesLocked}
              onPress={() => { Keyboard.dismiss(); setAttachmentMenu(false); setToolPanel({ kind: "reference", roomId: room.roomId }); }}
              style={[s.iconControl, { opacity: !draftReady || offline || writesLocked ? 0.45 : 1 }]}
            >
              <Quote size={20} color={colors.text} />
            </TouchButton>
            <TextInput
              ref={composer}
              accessibilityLabel="消息"
              accessibilityHint={Platform.OS==="web"?"回车换行，按 Ctrl 或 Command 加回车发送":undefined}
              onKeyPress={Platform.OS==="web"?event=>{
                if(!isSendShortcut(event.nativeEvent))return;
                event.preventDefault();
                if(canSend)void send();
              }:undefined}
              multiline
              editable={draftReady}
              onFocus={() => setAttachmentMenu(false)}
              placeholder={!draftReady ? "正在恢复草稿…" : width < 360 ? "发消息…" : "给" + roomTitle(room) + "发消息…"}
              placeholderTextColor={colors.muted}
              value={text}
              selection={mentionCursor?.place ? {start:mentionCursor.start,end:mentionCursor.end} : undefined}
              onSelectionChange={event => {
                if (text.includes("@")) setMentionCursor(event.nativeEvent.selection);
              }}
              onChangeText={(v) => {
                setTokens(rebaseMentions(text, v, tokens));
                setText(v);
                // Web may not emit a selection event when the edit itself moves the caret.
                if (Platform.OS === "web" && v.includes("@")) {
                  const input = composer.current as {selectionStart?:number; selectionEnd?:number} | null;
                  if (input?.selectionStart != null && input.selectionEnd != null)
                    setMentionCursor({start:input.selectionStart, end:input.selectionEnd});
                }
              }}
              style={[s.input, {
                color: colors.text,
                lineHeight: composerLineHeight,
                maxHeight: composerMaxHeight(height, fontScale),
                ...(Platform.OS === "web" ? {fieldSizing:"content",outlineColor:colors.green,borderRadius:10} : {}),
              }]}
            />
            {!text && !uploads.length && !reply ? (
              <TouchButton accessibilityRole="button" accessibilityLabel="开始语音对话"
                disabled={!voiceAllowed || busy}
                style={[s.send, { backgroundColor: colors.green, opacity: voiceAllowed && !busy ? 1 : 0.4 }]}
                onPress={() => Platform.OS==="web" ? showDialog("语音对话", "浏览器暂不支持语音对话，请使用文字消息。") : confirmVoice(roomTitle(room), () => {
                  if (!stillEditing()) return;
                  setAttachmentMenu(false);
                  setVoiceRoom(draftKey);
                })}>
                <Mic size={22} color={colors.bg} />
              </TouchButton>
            ) : <TouchButton
              accessibilityRole="button"
              accessibilityLabel="发送"
              accessibilityState={{ disabled: !canSend, busy: feedbackInRoom?.phase === "sending" }}
              disabled={!canSend}
              onPress={() => void send()}
              style={[s.send, { backgroundColor: colors.green, opacity: canSend ? 1 : 0.4 }]}
            >
              <ArrowUp size={22} color={colors.bg} />
            </TouchButton>}
          </GlassSurface>}
        </KeyboardAvoidingView>
      )}
      {tab === "收件箱" && !attentionSelection && (
        <ScrollView ref={inboxScroll} contentContainerStyle={s.page}
          onContentSizeChange={() => {
            if (!restoreInbox.current) return;
            inboxScroll.current?.scrollTo({y:inboxOffset.current,animated:false});
            restoreInbox.current = false;
          }}
          onScroll={event => {
            if (!restoreInbox.current) inboxOffset.current = event.nativeEvent.contentOffset.y;
          }} scrollEventThrottle={64}>
          {!!uncertain.length && <>
            <Text accessibilityRole="header" style={[s.sectionTitle,{color:colors.text}]}>待核对 · {uncertain.length}</Text>
            {uncertain.map(pendingCard)}
          </>}
          <Text accessibilityRole="header" style={[s.sectionTitle,{color:colors.text}]}>
            {inboxFilter==="记录"?"最近记录":inboxFilter==="未读"?"未读事项":
              computer?.allowApprovals===false||!visibleNeeds.length?"团队待办":"需要你处理"}
          </Text>
          {computer && <GlassSurface style={{borderRadius:20,marginBottom:14}}>
            <TouchButton accessibilityRole="button" disabled={writesLocked}
              onPress={()=>setToolPanel({kind:"statusBoard"})}
              style={[s.row,{minHeight:48,borderBottomWidth:0,opacity:writesLocked?0.5:1}]}>
              <Radar size={20} color={colors.green}/>
              <Text style={[s.title,{color:colors.text,flex:1}]}>团队指挥室</Text>
              <ChevronRight size={18} color={colors.muted}/>
            </TouchButton>
          </GlassSurface>}
          {offline && inbox?.receivedAt && <Text style={{color:colors.muted}}>
            离线 · 上次读取于 {new Date(inbox.receivedAt).toLocaleTimeString()}
          </Text>}
          {inboxFailed && !offline && <View style={s.actions}>
            <Text style={{color:colors.text}}>待办同步失败，当前内容可能不完整。</Text>
            {button("刷新待办", () => void refresh())}
          </View>}
          <Choices colors={colors} options={["全部","未读","待处理","记录"] as const} value={inboxFilter} onChange={setInboxFilter}/>
          {newAttention>1 && inboxFilter!=="记录" && button(
            newAttention>500?"将前 500 项标为已读":"全部标为已读 · "+newAttention,
            ()=>void markNotices(unreadReceipts.slice(0,500),"read"),undefined,markBusy||writesLocked||offline)}
          {!visibleNeeds.length&&!visibleNotices.length&&!inboxFailed&&!uncertain.length&&
            (inboxFilter!=="记录"||!recentReceipts.length)&&<Text style={{color:colors.muted,marginVertical:8}}>
            {inbox ? inboxFilter==="未读"?"没有未读事项":inboxFilter==="记录"?"暂无最近记录":"暂时没有待处理事项" : offline ? "暂无可用的待办快照" : "正在读取待办…"}
          </Text>}
          {visibleNeeds.map(entry => {
            const deadline = attentionDeadline(entry.item.expiresAt);
            return <View key={entry.kind+":"+entry.item.id} style={[s.card,{backgroundColor:colors.panel,borderColor:colors.line,paddingBottom:3}]}>
             <TouchButton accessibilityRole="button" style={{minHeight:44}} onPress={() => openAttention(entry)}>
              <Text style={[s.title,{color:colors.text}]} numberOfLines={2}>{attentionTitle(entry)}</Text>
              {entry.kind === "approval" ? approvalListContext(entry.item) :
                <Text style={{color:colors.muted}}>{attentionSource(entry.item)}</Text>}
              {entry.kind === "approval" && computer?.allowApprovals === false &&
                <Text style={{color:colors.muted}}>等待电脑审批 · 此设备仅可查看</Text>}
              {Number.isFinite(deadline) && <Text style={{color:colors.muted}}>有效期至 {new Date(deadline).toLocaleString()}</Text>}
             </TouchButton>
             {readControl(entry.item.inbox)}
            </View>;
          })}
          {visibleNotices.map(entry=><View key={entry.kind+entry.item.id} style={[s.card,{backgroundColor:colors.panel,borderColor:colors.line,paddingBottom:3}]}>
            <Text style={[s.title,{color:colors.text}]}>{entry.title}</Text>
            <Text numberOfLines={2} style={{color:colors.text,marginVertical:5}}>
              {annotateApprovalText(entry.item.title||attentionSource(entry.item)||"")} · {entry.item.id.slice(-8).toUpperCase()}
            </Text>
            <Text style={{color:colors.muted,lineHeight:21}}>{entry.hint}</Text>
            {sourceRoom(entry.item)&&<View style={s.actions}>
              {button(entry.kind==="job"&&!offline?"查看工作详情":"原会话",()=>openNotice(entry))}
            </View>}
            {readControl(entry.item.inbox)}
          </View>)}
          {!!recentReceipts.length && <Text accessibilityRole="header" style={[s.sectionTitle,{color:colors.text}]}>最近确认记录</Text>}
          {recentReceipts.map((item:any)=>{
            const result=approvalReceiptSummary(item);
            if(!result)return null;
            return <TouchButton key={item.id} accessibilityRole="button"
              onPress={()=>setAttentionSelection({id:item.id,kind:"approval"})}
              style={[s.card,{backgroundColor:colors.panel,borderColor:colors.line}]}>
              <Text style={[s.title,{color:colors.text}]}>{approvalDescription(item).summary}</Text>
              {approvalListContext(item)}
              <Text style={{color:colors.green,fontWeight:"600"}}>{result.title}</Text>
            </TouchButton>;
          })}
        </ScrollView>
      )}
      {tab === "收件箱" && attentionSelection && (
        <ScrollView key={attentionSelection.kind+":"+attentionSelection.id+":"+!!receipt} contentContainerStyle={s.page}
          keyboardShouldPersistTaps="handled">
          {!attentionItem && !receipt && <View>
            <Text accessibilityLiveRegion="polite" style={{color:colors.text}}>
              {readingAttention ? "正在读取待办…" : offline ? "离线期间无法核对此事项。" : inboxFailed ? "暂时无法读取待办。" : "此事项已处理或已失效。"}
            </Text>
            {!readingAttention && button("查看全部待办",closeAttention)}
          </View>}
          {receipt && <View style={[s.card,{backgroundColor:colors.panel,borderColor:colors.line}]}>
            <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={[s.title,{color:colors.text}]}>{receipt.title}</Text>
            {approvalContext(selectedReceipt)}
            <Text style={{color:colors.text}}>{approvalDescription(selectedReceipt).summary}</Text>
            {commandPreview(approvalCommand(selectedReceipt.toolName,selectedReceipt.display))}
            {!!approvalDescription(selectedReceipt).target && <Text selectable style={{color:colors.text}}>
              {annotateApprovalText(approvalDescription(selectedReceipt).target!)}
            </Text>}
            <Text style={{color:colors.muted}}>{receipt.detail}</Text>
            <View style={s.actions}>
              {sourceRoom(selectedReceipt) && button("返回原会话", () => {
                closeAttention();
                openRoom(sourceRoom(selectedReceipt),selectedReceipt);
              })}
              {receiptJobId && rooms.some(row => row.roomId === receiptRoomId) &&
                button("工作详情", () => openWork(receiptRoomId,receiptJobId), undefined,offline||writesLocked)}
              {attentionOrigin && button("全部待办",closeAttention)}
            </View>
          </View>}
          {attentionItem?.kind==="question" && <Text style={{color:colors.muted}}>{attentionSource(attentionItem.item)}</Text>}
          {offline && attentionItem && <Text style={{color:colors.muted}}>离线 · 待电脑连接后可操作</Text>}
          {attentionSelection.kind==="approval" && uncertain.filter(p=>p.method==="approvals.decide"&&p.input?.id===attentionSelection.id).map(pendingCard)}
          {(attentionItem?.kind === "approval" ? [attentionItem.item] : []).map((a: any) => {
            const card = mobileApprovalCard(a);
            const allowDecision=card.decisions.find(decision=>decision!=="deny");
            const description=toolApprovalSummary(card.toolName,a.display),change=approvalChangeText(a.change);
            const imessage=imessageApprovalFront(card.toolName,a.display);
            const member=botById.get(a.botId)?.name?.replace(/ · KTeam .+$/, "") ?? "成员";
            const target=a.fileMutation?.path??(a.canAllowWindow===true?a.windowAppName:description.target);
            return (
            <View
              key={a.id}
              style={[
                s.card,
                { backgroundColor: colors.panel, borderColor: colors.line },
              ]}
            >
              {(card.warning || hasApprovalControl(member)) && <Text accessibilityRole="alert" style={{color:colors.text,fontWeight:"bold",marginBottom:8}}>{approvalInvisibleWarning}</Text>}
              <Text style={[s.title, { color: colors.text }]}>
                {annotateApprovalText(member)}请求{a.fileMutation?fileOperationLabel(a.fileMutation.operation):description.summary}
              </Text>
              {approvalContext(a)}
              {computer?.allowApprovals === false && <Text style={{color:colors.muted,marginVertical:8}}>
                {names.mobile_approval_not_granted}
              </Text>}
              {commandPreview(approvalCommand(card.toolName,a.display))}
              {target && <Text style={{color:colors.muted}}>{annotateApprovalText(target)}</Text>}
              {change && <Text style={{ color: colors.text, marginBottom: 8 }}>{annotateApprovalText(change)}</Text>}
              <MailApprovalFront toolName={card.toolName} display={a.display} colors={colors} embedded/>
              {card.reason ? (
                <Text style={{ color: colors.text, marginBottom: 8 }}>{card.reason}</Text>
              ) : null}
              {card.risk ? (
                <Text style={{ color: colors.muted, marginBottom: 8 }}>{card.risk}</Text>
              ) : null}
              {card.mixedInspection ? (
                <Text style={{ color: colors.text, marginBottom: 8 }}>{mixedInspectionWarning}</Text>
              ) : null}
              {card.targets.map((target) => (
                <Text key={target.label + target.target} selectable style={{ color: colors.text, lineHeight:21, marginBottom:6 }}>
                  {target.label} {target.target}
                </Text>
              ))}
              {card.directories.map((directory) => (
                <Text key={directory} selectable style={{ color: colors.text, lineHeight:21, marginBottom:6 }}>
                  涉及目录 {directory}
                </Text>
              ))}
              {imessage && <>
                <Text style={{ color: colors.text, marginTop: 8 }}>收件人</Text>
                <Text selectable style={{ color: colors.text }}>{annotateApprovalText(imessage.recipient)}</Text>
                <Text style={{ color: colors.text, marginTop: 8 }}>完整正文</Text>
                <Text selectable style={{ color: colors.text }}>{annotateApprovalText(imessage.text)}</Text>
              </>}
              {button(openApprovalDetails===a.id?"收起技术详情":"技术详情",
                ()=>setOpenApprovalDetails(current=>current===a.id?undefined:a.id))}
              {openApprovalDetails===a.id && <Text
                selectable
                style={{
                  color: colors.text,
                  fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
                  fontSize: 12,
                  marginVertical: 8,
                }}
              >
                {card.parameters}
              </Text>}
              {card.expiresAt ? (
                <Text style={[s.caption, { color: colors.muted, marginBottom: 8 }]}>
                  有效期至 {new Date(card.expiresAt).toLocaleString()}。过期后仍可从工作详情继续。
                </Text>
              ) : null}
              {sourceRoom(a) && button("原会话", () => openInboxRoom(sourceRoom(a).roomId), undefined, offline)}
              {awaitingDecision(a.id) ? <Text style={{color:colors.muted,marginTop:12}}>原决定待核对，不会重复提交。</Text> :
              computer?.allowApprovals !== false && <View style={s.actions}>
                {card.decisions.includes("deny") && button(
                  "拒绝",
                  () => void decide({ ...a, hash: card.hash }, "deny"),
                  undefined,
                  mobileActionDisabled("approval", { locked: writesLocked, busy, offline }),
                )}
                {allowDecision && button(
                  allowDecision === "allow_window" ? (a.windowAppScope ? applicationApprovalLabel(a.windowAppName) : "允许本次工作操作此窗口") : "仅本次允许",
                  () => void decide({ ...a, hash: card.hash }, allowDecision),
                  <Check size={16} color={colors.green} />,
                  mobileActionDisabled("approval", { locked: writesLocked, busy, offline }),
                )}
              </View>}
            </View>
            );
          })}
          {(attentionItem?.kind === "question" ? [attentionItem.item] : []).map((q: any) => (
            <Question
              key={q.id}
              q={q}
              colors={colors}
              disabled={offline || writesLocked}
              onOpen={(q.sourceRoomId || q.roomId) && !offline ? () => void openInboxRoom(q.sourceRoomId ?? q.roomId) : undefined}
              onAnswer={async (answer: string) => {
                await call("questions.answer", {
                  operationId: uid(),
                  id: q.id,
                  answer,
                });
                const snapshot = await call("inbox.read");
                updateInbox(snapshot);
                if (!snapshot.questions?.some((item:any) => item.id === q.id)) finishAttention(q.id);
              }}
            />
          ))}
        </ScrollView>
      )}
      {tab === "产物" && (
        <ScrollView contentContainerStyle={s.page}>
          <Text style={[s.sectionTitle, { color: colors.text }]}>
            生成的文件
          </Text>
          {button(
            "刷新文件",
            () => void requestFiles(),
            <RefreshCw size={16} color={colors.green} />,
          )}
          {!files.length && (
            <Text
              style={[s.caption, { color: colors.muted, marginVertical: 22 }]}
            >
              {mobileFilesPlaceholder({ overviewReady, filesReady, offline })}
            </Text>
          )}
          {(!!files.length||!!fileQuery)&&<QueryField colors={colors} label="搜索产物" placeholder="搜索文件名或会话" value={fileQuery} onChange={setFileQuery}/>}
          {!!files.length&&!filteredFiles.length&&button("没有匹配项，显示全部",()=>setFileQuery(""))}
          {filteredFiles.map((f) => (
            <TouchButton
              key={f.id}
              onPress={() => void viewFile(f)}
              style={[s.row, { borderBottomColor: colors.line }]}
            >
              <FileText size={22} strokeWidth={1.6} color={colors.green} />
              <View style={{ flex: 1 }}>
                <Text style={{ color: colors.text, fontSize: 15 }}>
                  {f.name}
                </Text>
                <Text style={[s.caption, { color: colors.muted }]}>
                  {f.roomTitle} · {(f.bytes / 1024).toFixed(1)} KB
                </Text>
              </View>
              <ChevronRight size={17} color={colors.muted} />
            </TouchButton>
          ))}
        </ScrollView>
      )}
      {tab === "我" && pairing && (
        <ScrollView contentContainerStyle={s.pairingProgress}>
          <View style={s.pairingDetails} accessibilityLiveRegion="polite">
            <View style={[s.pairingSymbol, { backgroundColor: colors.user }]}>
              <Monitor size={36} strokeWidth={1.5} color={colors.green} />
            </View>
            <Text accessibilityRole="header" style={[s.sectionTitle, { color: colors.text, textAlign: "center" }]}>
              {pairingPhase === "connecting" ? "正在连接电脑" :
                pairingPhase === "waiting" ? "等待电脑确认" : "核对配对码"}
            </Text>
            <Text style={[s.caption, { color: colors.muted, textAlign: "center" }]} numberOfLines={2}>
              {pairingName}
            </Text>
            {pairingPhase === "connecting" ? <ActivityIndicator size="small" color={colors.green} /> : (
              <>
                <Text selectable style={[s.pairingCode, { color: colors.text }]}>{pairCode}</Text>
                <Text style={[s.caption, { color: colors.muted, textAlign: "center" }]}>
                  两边显示的配对码一致时，请确认连接。
                </Text>
              </>
            )}
          </View>
          <View style={s.pairingActions}>
            {pairingPhase === "confirming" && (
              <TouchButton
                accessibilityRole="button"
                onPress={() => {
                  pairConfirmed.current = true;
                  const held = heldPair.current;
                  if (held) void commitPair.current(held).catch((e) => tell(e));
                  else setPairingPhase("waiting");
                }}
                style={[s.pairingConfirm, { backgroundColor: colors.green }]}
              >
                <Text style={[s.pairingActionText, { color: colors.bg }]}>确认连接</Text>
              </TouchButton>
            )}
            <TouchButton accessibilityRole="button" onPress={cancelPair} style={s.pairingCancel}>
              <Text style={{ color: colors.muted, fontSize: 15 }}>取消连接</Text>
            </TouchButton>
          </View>
        </ScrollView>
      )}
      {tab === "我" && !pairing && (
        <ScrollView
          contentContainerStyle={s.page}
          keyboardShouldPersistTaps="handled"
        >
          {!!saved.length && <Text style={[s.sectionTitle, { color: colors.text }]}>
            电脑连接
          </Text>}
          {saved.map((c) => (
            <View
              key={c.installationId}
              style={[
                s.card,
                { backgroundColor: colors.panel, borderColor: colors.line },
              ]}
            >
              <Text style={[s.title, { color: colors.text }]}>
                {c.computerName}
              </Text>
              <Text style={[s.caption, { color: colors.muted, marginTop: 6 }]}>
                设备编号 {mobileDeviceLabel(c.credentialId)}
                {typeof c.allowApprovals === "boolean" && (c.allowApprovals ? " · 可处理审批" : " · 不可处理审批")}
                {c.allowTaskReview===true?" · 可验收任务":" · 不可验收任务"}
              </Text>
              {c.credentialId === computer?.credentialId && (
                <Text style={[s.caption, { color: colors.muted, marginTop: 4 }]}>
                  {status}{!offline && directoryState === "failed" && " · 会话同步失败"}
                  {directorySyncedAt ? "\n上次同步 " + new Date(directorySyncedAt).toLocaleString() : ""}
                </Text>
              )}
              <View style={s.actions}>
                {button(
                  c.credentialId === computer?.credentialId
                    ? offline
                      ? "重新连接此电脑"
                      : "当前电脑"
                    : "切换到此电脑",
                  () => {
                    if (c.credentialId === computer?.credentialId) reconnect();
                    else {
                      void selectComputer(c);
                      setComputer(c);
                    }
                    setTab("会话");
                  },
                )}
                {button("移除", () =>
                  showDialog(
                    "移除此电脑？",
                    "仅移除手机上的连接，电脑可在设置中撤销设备权限。",
                    [
                      { text: "取消" },
                      {
                        text: "移除",
                        style: "destructive",
                        onPress: () =>
                          void forgetComputer(c).then(async () => {
                            const all = await computers();
                            setSaved(all);
                            if (c.credentialId === computer?.credentialId)
                              setComputer(all[0]);
                          }),
                      },
                    ],
                  ),
                )}
              </View>
            </View>
          ))}
          <Text style={[s.sectionTitle, { color: colors.text, marginTop: saved.length ? 24 : 0 }]}>
            {saved.length ? "连接新电脑" : "连接电脑"}
          </Text>
          <Text style={[s.caption, { color: colors.muted, marginBottom: 16 }]}>
            在电脑端打开「设置 → 手机连接」显示二维码。同一 Wi-Fi
            下扫码后，在电脑确认这部手机。
          </Text>
          {button(
            "扫描二维码",
            () => void startScan(),
            <QrCode size={18} color={colors.green} />,
            pairing,
          )}
          {!manualPair && !pairing && (
            <TouchButton
              accessibilityRole="button"
              style={{ paddingVertical: 20 }}
              onPress={() => setManualPair(true)}
            >
              <Text style={{ color: colors.green }}>
                无法扫码？粘贴配对链接
              </Text>
            </TouchButton>
          )}
          {manualPair && (
            <>
              <TextInput
                ref={pairInput}
                accessibilityLabel="配对链接"
                secureTextEntry
                selectTextOnFocus
                blurOnSubmit={false}
                submitBehavior="submit"
                returnKeyType="go"
                onSubmitEditing={() => { if (pairLink.trim()) void pair(pairLink); }}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="在此粘贴配对链接"
                placeholderTextColor={colors.muted}
                value={pairLink}
                onChangeText={value => {
                  setPairLink(value);
                  setPairRetry(undefined);
                  setError("");
                }}
                style={[
                  s.linkInput,
                  {
                    color: colors.text,
                    borderColor: colors.line,
                    backgroundColor: colors.panel,
                  },
                ]}
              />
              <View style={s.actions}>
                {button("连接", () => void pair(pairLink), <Smartphone size={18} color={colors.green} />, !pairLink.trim())}
                {!!pairLink && button("清空链接", () => {
                  setPairLink("");
                  setPairRetry(undefined);
                  setError("");
                  pairInput.current?.focus();
                })}
              </View>
            </>
          )}
          {pairing &&
            button("取消配对", () => {
              cancelPair();
            })}
          <Text style={[s.caption, { color: colors.muted, marginTop: 24 }]}>
            手机不保存模型密钥。电脑离线时可查看已同步内容并编辑草稿。
          </Text>
          <View style={{ marginTop: 24 }}>
            {computer&&button("插件",()=>setToolPanel({kind:"plugins"}),undefined,offline||writesLocked)}
            {button("开源许可", () =>
              setPreview({ kind: "licenses", name: "开源许可" }),
            )}
          </View>
        </ScrollView>
      )}
      {!room && computer && (tab === "会话" || tab === "产物") && (
        <GlassSurface style={[s.tabs, { bottom: Math.max(insets.bottom, 14) }]}>
          {(
            [
              ["会话", "团队", MessageCircle],
              ["产物", "产物", FolderOpen],
            ] as const
          ).map(([value, label, Icon]) => (
            <TouchButton
              key={value}
              accessibilityRole="tab"
              accessibilityLabel={label}
              accessibilityState={{ selected: tab === value }}
              onPress={() => setTab(value)}
              style={[s.tab, tab === value && { backgroundColor: colors.user }]}
            >
              <Icon
                size={22}
                strokeWidth={1.7}
                color={tab === value ? colors.green : colors.muted}
              />
              <Text
                style={{
                  fontSize: 12,
                  fontWeight: tab === value ? "600" : "400",
                  color: tab === value ? colors.green : colors.muted,
                }}
              >
                {label}
              </Text>
            </TouchButton>
          ))}
        </GlassSurface>
      )}
      <Modal
        visible={scan}
        animationType="slide"
        presentationStyle="fullScreen"
        onRequestClose={() => setScan(false)}
      >
        <View style={{ flex: 1, backgroundColor: "#141c1c" }}>
          {scan && (
            <CameraView
              style={StyleSheet.absoluteFill}
              facing="back"
              enableTorch={torch}
              barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
              onMountError={() =>
                setScanError("相机暂不可用，请检查权限，或改用粘贴链接")
              }
              onBarcodeScanned={(r) => {
                if (scanConsumed.current || pairingActive.current) return;
                try {
                  parseInvitation(r.data);
                } catch (e) {
                  setScanError(
                    errorText(e).includes("过期")
                      ? "二维码已过期，请在电脑上刷新"
                      : "这不是 KTeam 配对二维码，请对准电脑上的二维码",
                  );
                  return;
                }
                scanConsumed.current = true;
                setScan(false);
                setTorch(false);
                void pair(r.data);
              }}
            />
          )}
          <View
            pointerEvents="none"
            collapsable={false}
            renderToHardwareTextureAndroid
            style={s.scanShade}
          >
            <View style={s.scanShadeTop} />
            <View style={s.scanMiddle}>
              <View style={s.scanShadeSide} />
              <View style={s.scanTarget} accessibilityLabel="二维码对准框">
                <View style={[s.scanCorner, s.scanTopLeft]} />
                <View style={[s.scanCorner, s.scanTopRight]} />
                <View style={[s.scanCorner, s.scanBottomLeft]} />
                <View style={[s.scanCorner, s.scanBottomRight]} />
              </View>
              <View style={s.scanShadeSide} />
            </View>
            <View style={s.scanShadeBottom} />
          </View>
          <SafeAreaView collapsable={false} style={s.scanChrome}>
            <View style={s.scanHeader}>
              <TouchButton
                accessibilityRole="button"
                accessibilityLabel="关闭扫码"
                onPress={() => setScan(false)}
                style={s.scanClose}
              >
                <X size={23} color="white" />
              </TouchButton>
              <Text style={{ color: "white", fontSize: 18, fontWeight: "600" }}>
                连接电脑
              </Text>
              <View style={{ width: 44 }} />
            </View>
            <View style={s.scanInstruction} pointerEvents="none">
              <Text
                style={{
                  color: "white",
                  fontSize: 23,
                  fontWeight: "600",
                  textAlign: "center",
                }}
              >
                将二维码放入框内
              </Text>
              <Text
                style={{
                  color: "#d8e8e4",
                  fontSize: 14,
                  textAlign: "center",
                  marginTop: 12,
                }}
              >
                电脑 KTeam → 设置 → 手机连接
              </Text>
            </View>
            <View style={s.scanFooter}>
              <Text
                accessibilityLiveRegion="polite"
                style={{
                  color: scanError ? "#ffe0ba" : "white",
                  textAlign: "center",
                  fontSize: 14,
                  lineHeight: 22,
                  marginBottom: 24,
                }}
              >
                {scanError || "识别后自动连接，无需再次点击"}
              </Text>
              <TouchButton
                accessibilityRole="button"
                accessibilityLabel={torch ? "关闭手电筒" : "打开手电筒"}
                onPress={() => setTorch(!torch)}
                style={s.scanTorch}
              >
                {torch ? (
                  <ZapOff size={23} color="white" />
                ) : (
                  <Zap size={23} color="white" />
                )}
              </TouchButton>
              <TouchButton
                accessibilityRole="button"
                onPress={() => {
                  setScan(false);
                  setManualPair(true);
                  setTab("我");
                }}
                style={{ padding: 20 }}
              >
                <Text style={{ color: "white", fontSize: 14 }}>
                  无法扫码？粘贴链接
                </Text>
              </TouchButton>
            </View>
          </SafeAreaView>
        </View>
      </Modal>
      <Modal visible={!!toolPanel&&!writesLocked} animationType="slide" presentationStyle="pageSheet"
        onRequestClose={()=>setToolPanel(undefined)} onDismiss={focusComposerAfterQuote}>
        <SafeAreaView style={[s.safe,{backgroundColor:colors.bg}]}>
          <View style={[s.header,{borderBottomColor:colors.line}]}>
            <View style={{flex:1,minWidth:0}}>
            <Text accessibilityRole="header" style={[s.title,{color:colors.text}]}>
              {toolPanel?.kind==="append"&&toolPanel.independent?"另提问题":toolPanel?({work:"工作记录",search:"聊天记录",details:"会话详情",message:"消息操作",routines:"例行任务",daily:"简报",published:"简报详情",peers:"成员消息往来",plugins:"插件",commands:"插件命令",member:"创建成员",group:"新建群聊",reference:"引用其他会话的消息",append:"补充当前工作",mail:"邮箱能力",statusBoard:"团队指挥室"})[toolPanel.kind]:""}
            </Text>
            {toolPanel?.kind==="details"&&room?.roomId===toolPanel.roomId&&
              <Text style={[s.caption,{color:colors.muted}]} selectable numberOfLines={2}>{headerTitle}</Text>}
            </View>
            {toolPanel?.kind==="work"&&toolPanel.jobId&&button("全部工作",()=>setToolPanel({kind:"work",roomId:toolPanel.roomId}))}
            {button("关闭",()=>setToolPanel(undefined))}
          </View>
          {toolPanel?.kind==="details"&&room?.roomId===toolPanel.roomId&&<DetailsPanel key={toolPanel.roomId}
            {...toolProps} roomId={toolPanel.roomId} work={work} stale={staleWork||offline}
            person={id=>botById.get(id)?.name?.replace(/ · KTeam .+$/,"")??"团队成员"}
            canReview={computer?.allowTaskReview===true}
            onRefresh={()=>void refresh()}
            onPending={()=>{setToolPanel(undefined);showInbox();}}
            checkingTasks={uncertain.filter(item=>item.method==="tasks.review"&&item.sourceRoomId===toolPanel.roomId)
              .map(item=>item.input?.taskRef)}
            originText={originText} onMessage={locate} onWork={id=>openWork(toolPanel.roomId,id)}
            pending={uncertain.some(item=>item.method==="notes.save"&&item.sourceRoomId===toolPanel.roomId)}
            draft={note.draft} draftReady={note.ready} draftStatus={note.status} setDraft={note.edit}/>}
          {toolPanel?.kind==="message"&&room?.roomId===toolPanel.roomId&&(()=>{
            const selected=messageById.get(toolPanel.messageId);
            if(!selected)return <Text style={{padding:16,color:colors.muted}}>消息已更新，请重新打开。</Text>;
            return <MessageActions key={toolPanel.messageId} {...toolProps} message={selected} author={searchAuthor(selected)}
              draftReady={draftReady} onReply={()=>replyTo(selected)}
              hasDraft={!!note.draft} notesReady={note.ready}
              onNote={draft=>{
                if(roomRef.current?.roomId!==draft.roomId||!note.ready)return;
                if(!note.draft)note.edit(draft);
                setToolPanel({kind:"details",roomId:draft.roomId});
              }}
              onWork={toolPanel.jobId?()=>openWork(toolPanel.roomId,toolPanel.jobId!):undefined}
              pending={uncertain.some(item=>item.method==="messages.organize"&&item.sourceRoomId===toolPanel.roomId)}
              onPending={()=>{setToolPanel(undefined);showInbox();}}
              onMark={mark=>{
                if(roomRef.current?.roomId!==toolPanel.roomId)return;
                confirmedMarkVersion.current++;
                setMessageMarks(previous=>[...previous.filter(row=>row.messageId!==mark.messageId),mark]);
                void refresh();
              }}/>;
          })()}
          {toolPanel?.kind==="search"&&room?.roomId===toolPanel.roomId&&<MessageSearch
            colors={colors} key={toolPanel.roomId} messages={reversedMessages} author={searchAuthor} roomId={toolPanel.roomId} call={call}
            onOpen={message=>locate(message.messageId)} onReply={replyTo} draftReady={draftReady}
            offline={offline} more={availableHistory} loading={loadingEarlier} failed={earlierFailed} load={()=>void loadOlder(true)}/>}
          {toolPanel?.kind==="statusBoard" && !writesLocked && <MobileStatusBoard
            key={computer?.credentialId} colors={colors} dark={dark} call={call} button={button} offline={offline}
            motion={allowMotion && !offline} directory={rooms} bots={bots}
            onOpenRoom={id=>{setToolPanel(undefined);openInboxRoom(id);}}
            onInbox={()=>{
              setToolPanel(undefined);
              if (!offline) void call("inbox.read").then(updateInbox).catch(tell);
            }}/>}
          {toolPanel?.kind==="reference"&&room?.roomId===toolPanel.roomId&&<MobileReferencePicker room={room} rooms={rooms} call={call} button={button} colors={colors}
            onInsert={reference=>{
              setText(value=>[value,reference.quote].filter(Boolean).join("\n\n"));
              focusQuotedDraft.current = { roomId: room.roomId, credentialId: computer?.credentialId };
              setToolPanel(undefined);
            }}/>}
          {toolPanel?.kind==="append"&&room?.roomId===toolPanel.roomId&&<MobileWorkInput key={toolPanel.jobId} independent={toolPanel.independent}
            cap={work?.inputCapabilities?.find((item:any)=>item?.jobId===toolPanel.jobId)} button={button} colors={colors}
            onSubmit={async text=>{
              const cap=work?.inputCapabilities?.find((item:any)=>item?.jobId===toolPanel.jobId);
              await mutateTool("work.append",{roomId:toolPanel.roomId,jobId:toolPanel.jobId,text,mode:toolPanel.independent?"independent":cap?.supported?"append":"queue",...(!toolPanel.independent&&cap?.supported?{token:cap.token}:{})});
              setToolPanel(undefined);await refresh();
            }}/>}
          {toolPanel?.kind==="work"&&(toolPanel.jobId
            ?<WorkDetailPanel key={toolPanel.jobId} roomId={toolPanel.roomId} jobId={toolPanel.jobId} bots={bots} {...toolProps}
              onFollow={id=>openWork(toolPanel.roomId,id)}
              onContinue={canResume&&recoveryJob?.id===toolPanel.jobId?confirmResume:undefined}
              onExpired={witness=>confirmWork(toolPanel.roomId,toolPanel.jobId!,expiredContext,witness)}
              onMessage={room?.roomId===toolPanel.roomId?(id,label)=>locate(id,label):undefined}
              {...workContext} onAttention={() => {setToolPanel(undefined);showInbox(workAttention(toolPanel.jobId!));}}/>
            :<WorkListPanel key={toolPanel.roomId} roomId={toolPanel.roomId} {...workContext} onOpen={id=>openWork(toolPanel.roomId,id)}
              onMail={room?.roomId===toolPanel.roomId&&members.length===1?()=>setToolPanel({kind:"mail",roomId:toolPanel.roomId,botId:members[0].botId}):undefined} {...toolProps}/>)}
          {toolPanel?.kind==="mail"&&<MailCapabilityPanel key={toolPanel.roomId+":"+toolPanel.botId} roomId={toolPanel.roomId} botId={toolPanel.botId} {...toolProps}/>}
          {toolPanel?.kind==="published"&&room?.roomId===toolPanel.roomId&&publishedCard&&
            <PublishedBrief key={toolPanel.messageId} roomId={toolPanel.roomId} messageId={toolPanel.messageId}
              card={publishedCard} onUpdate={()=>void refresh()} {...toolProps}/>}
          {toolPanel?.kind==="peers"&&room?.roomId===toolPanel.roomId&&
            <PeerExchangesPanel key={toolPanel.roomId} roomId={toolPanel.roomId} originIds={toolPanel.originIds} bots={bots} {...toolProps}/>}
          {toolPanel?.kind==="routines"&&<RoutinesPanel key={toolPanel.roomId} roomId={toolPanel.roomId} {...toolProps} onDaily={()=>setToolPanel({kind:"daily",roomId:toolPanel.roomId})} onResult={id=>void (async()=>{
            const result=await call("messages.get",{roomId:toolPanel.roomId,messageId:id});
            if(roomRef.current?.roomId!==toolPanel.roomId)return;
            setToolPanel(undefined);
            setPreview({kind:"markdown",name:"例行任务答复",content:messageDisplayText(result.message)});
          })().catch(tell)}/>}
          {toolPanel?.kind==="daily"&&<AssistantDailyPanel key={toolPanel.roomId} roomId={toolPanel.roomId} {...toolProps}
            rooms={rooms.filter(value=>value.kind==="group"||value.kind==="direct")}
            onAttention={() => { setToolPanel(undefined); showInbox(); }}
            onDraft={(target,draft)=>{
              if(roomRef.current?.roomId!==toolPanel.roomId)return;
              if(target===toolPanel.roomId){
                setText(value=>value.trim()?value+"\n\n"+draft:draft);
                setToolPanel(undefined);
                return;
              }
              const next=rooms.find(value=>value.roomId===target);
              if(!next)return;
              initialDraft.current={roomId:target,text:draft,append:true};
              setToolPanel(undefined);
              openRoom(next);
            }}/>}
          {toolPanel?.kind==="plugins"&&<PluginsPanel {...toolProps}/>}
          {toolPanel?.kind==="commands"&&<PluginCommandsPanel {...toolProps} onDraft={draft=>{
            if(roomRef.current?.roomId!==toolPanel.roomId)return;
            if(isPluginCommand(text))setTokens([]);
            setText(value=>!value.trim()||isPluginCommand(value)?draft:value+"\n\n"+draft);
            setToolPanel(undefined);
          }}/>}
          {toolPanel?.kind==="group"&&<GroupPanel {...toolProps} pending={pendingGroups}
            onMember={()=>setToolPanel({kind:"member"})}
            onPending={()=>{setToolPanel(undefined);showInbox();}}
            onCreated={result=>{
              setToolPanel(undefined);
              setQueryText("");
              openRoom({...result.room,kind:"group"});
              void refresh();
            }}/>}
          {toolPanel?.kind==="member"&&<MemberPanel {...toolProps} pending={pendingMembers}
            onPending={()=>{setToolPanel(undefined);showInbox();}} onCreated={result=>{
            const preset=memberPresets.find(candidate=>candidate.id===result.presetId);
            if(preset)initialDraft.current={roomId:result.roomId,text:preset.firstTask};
            setToolPanel(undefined);
            openRoom({roomId:result.roomId,title:result.bot.name,kind:"direct",botId:result.bot.id});
          }}/>}
        </SafeAreaView>
      </Modal>
      <Modal
        visible={!!preview}
        animationType="slide"
        presentationStyle="fullScreen"
        onRequestClose={diff ? closeDiff : closePreview}
      >
        <SafeAreaView {...previewBack} style={[s.safe, { backgroundColor: colors.bg }]}>
          <View style={[s.header, { borderBottomColor: colors.line }]}>
            <FileText size={19} color={colors.green} style={{ flexShrink: 0 }} />
            <FileLabel name={preview?.name ?? "产物查看器"} color={colors.text} heading />
            {diff ? button("返回预览",closeDiff) : button("关闭", closePreview, <X size={18} color={colors.text} />)}
          </View>
          {preview?.roomId && preview.toolCallId && <View style={[s.actions,{paddingHorizontal:16}]}>
            {previewIndex > 0 && button("上一个产物",() => void viewFile(previewFiles[previewIndex-1],preview.siblings))}
            {previewIndex >= 0 && previewIndex + 1 < previewFiles.length &&
              button("下一个产物",() => void viewFile(previewFiles[previewIndex+1],preview.siblings))}
            {!diff && ["text","markdown"].includes(preview.kind) &&
              button("查看版本差异",() => void openDiff(),undefined,offline)}
          </View>}
          {preview?.cached && !diff && <Text style={[s.caption,{color:colors.muted,paddingHorizontal:16}]}>正在显示手机缓存</Text>}
          {preview?.truncated && !diff && <Text style={[s.caption,{color:colors.muted,paddingHorizontal:16}]}>仅显示文件开头</Text>}
          {diff?.view&&diffKey&&<ScrollView style={{flexGrow:0,maxHeight:280,paddingHorizontal:16}} keyboardShouldPersistTaps="handled">
            <ArtifactReviewActions key={diffKey} {...toolProps} roomId={preview.roomId} toolCallId={preview.toolCallId} view={diff.view} onRefresh={()=>void openDiff()}/>
          </ScrollView>}
          {diff ? (diff.view && diffKey ? <ArtifactDiff key={diffKey} view={diff.view} colors={colors}
            position={diffPositions.current.get(diffKey)}
            onPosition={position => {
              const cache = diffPositions.current;
              if (!cache.has(diffKey) && cache.size >= 50) cache.delete(cache.keys().next().value!);
              cache.set(diffKey,position);
            }}/> : <Text style={{padding:24,color:colors.muted}}>{diff.error ?? "正在读取版本差异…"}</Text>
          ) : preview?.loading ? (
            <Text style={{ padding: 24, color: colors.muted }}>正在读取…</Text>
          ) : preview?.kind === "licenses" ? (
            <FlatList
              data={licenseNotices}
              keyExtractor={(n) => n.name + "@" + n.version}
              renderItem={({ item: n }) => (
                <TouchButton
                  onPress={() =>
                    setPreview({
                      kind: "text",
                      name: n.name + " " + n.version,
                      content: n.text,
                    })
                  }
                  style={[s.row, { borderBottomColor: colors.line }]}
                >
                  <Text style={{ color: colors.text, flex: 1 }}>
                    {n.name} {n.version}
                  </Text>
                  <Text style={{ color: colors.muted }}>{n.license}</Text>
                </TouchButton>
              )}
            />
          ) : preview?.kind === "html" ? (
            <WebView
              source={{ html: safeHTML(preview.content) }}
              javaScriptEnabled={false}
              domStorageEnabled={false}
              allowFileAccess={false}
              originWhitelist={["about:blank"]}
              onShouldStartLoadWithRequest={(r) => r.url === "about:blank"}
              setSupportMultipleWindows={false}
              style={{ flex: 1, backgroundColor: colors.panel }}
            />
          ) : preview?.kind === "image" ? (
            <ScrollView
              maximumZoomScale={4}
              minimumZoomScale={1}
              contentContainerStyle={{ flexGrow: 1, justifyContent: "center" }}
            >
              <Image
                accessibilityLabel={preview.name}
                resizeMode="contain"
                source={{
                  uri:
                    "data:" + preview.mediaType + ";base64," + preview.content,
                }}
                style={{ width: "100%", height: 500 }}
              />
            </ScrollView>
          ) : (
            <ScrollView contentContainerStyle={s.page}>
              {preview?.kind === "markdown" ? (
                <Markdown
                  style={{
                    textgroup: { minWidth: 0, maxWidth: "100%", flexShrink: 1 },
                    body: { color: colors.text, fontSize: 15, lineHeight: 24 },
                    heading1: { fontSize: 28, lineHeight: 36 },
                    heading2: { fontSize: 24, lineHeight: 32 },
                    heading3: { fontSize: 20, lineHeight: 28 },
                  }}
                  onLinkPress={(url) => {
                    if (/^https?:\/\//i.test(url)) void Linking.openURL(url);
                    return false;
                  }}
                >
                  {preview.content}
                </Markdown>
              ) : (
                <Text selectable style={{ color: colors.text }}>
                  {preview?.kind === "unsupported"
                    ? "此文件暂不支持手机预览，请在电脑核对。"
                    : preview?.kind === "download"
                      ? "可通过系统分享或文件查看器打开。"
                    : preview?.content}
                </Text>
              )}
            </ScrollView>
          )}
          {preview?.error && (
            <View style={s.page}>
              <Text style={{ color: colors.text }}>
                暂时无法打开：{preview.error}
              </Text>
              {preview.target && button("重试", () => void openAsset(preview.target,preview.siblings))}
            </View>
          )}
          {!diff && preview?.content && !preview?.truncated &&
            button("系统分享 / 外部打开", () => {
              void (async () => {
                const f = new File(
                  Paths.cache,
                  "kteam-preview-" +
                    uid() +
                    "-" +
                    String(preview.name).replace(/[^\p{L}\p{N}._-]/gu, "_"),
                );
                f.write(
                  preview.kind === "image" || preview.kind === "download"
                    ? new Uint8Array(Buffer.from(preview.content, "base64"))
                    : preview.content,
                );
                await Sharing.shareAsync(f.uri);
              })().catch(tell);
            })}
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
    {dialogView}
    </TouchMotion.Provider>
    </DialogContext.Provider>
  );
}
// Android multiline text and web can both truncate the extension even with
// ellipsizeMode="middle". Keep the suffix visible for similarly named files.
function FileLabel({name, color, heading}: {name: string; color: string; heading?: boolean}) {
  const chars = Array.from(name);
  const dot = name.lastIndexOf(".");
  const keep = dot > 0 && chars.length > 11 ? Math.min(7, name.length - dot + 3) : 0;
  const style = { color, fontWeight: heading ? "600" as const : "400" as const };
  return (
    <View accessible accessibilityLabel={name} style={{ flexShrink: 1, flexGrow: heading ? 1 : 0, minWidth: 0, flexDirection: "row" }}>
      <Text numberOfLines={1} style={[style, {flexShrink: 1, minWidth: 0}]}>{chars.slice(0,chars.length-keep).join("")}</Text>
      {!!keep && <Text numberOfLines={1} ellipsizeMode="head" style={[style, {flexShrink: 0, maxWidth: "80%"}]}>{chars.slice(-keep).join("")}</Text>}
    </View>
  );
}
function Attachment({ message, file, position, readAsset, onOpen, offline, colors }: any) {
  const target = useMemo<AssetTarget>(() => ({
    roomId: message.roomId, messageId: message.messageId, fileId: file.fileId,
    name: file.name, sha256: file.sha256, extension: file.extension,
  }), [message.roomId, message.messageId, file.fileId, file.name, file.sha256, file.extension]);
  const [resolved, setResolved] = useState<{
    target: AssetTarget; photo: ReturnType<typeof messagePhotoPreview>; decoded?: boolean;
  }>();
  useEffect(() => {
    let current = true;
    setResolved(undefined);
    const done = (preview: AssetPreview | null) => {
      const photo = messagePhotoPreview(target, preview);
      if (current && photo.kind !== "file") setResolved({ target, photo });
    };
    void readAsset(target, { preferCached: true }).then(({ preview }: { preview: AssetPreview }) => done(preview))
      .catch(() => done(null));
    return () => { current = false; };
  }, [readAsset, target, offline]);
  const photo = resolved?.target === target ? resolved.photo : messagePhotoPreview(target);
  const loading = photo.kind === "loading" || photo.kind === "image" && !resolved?.decoded;
  const label = photo.kind === "file" ? "打开附件 " + file.name :
    "打开第 " + position + " 个附件，图片" + (loading ? "，正在读取" : photo.kind === "unavailable" ? "，预览不可用" : "");
  return (
    <TouchButton
      onPress={() => void onOpen(target)}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{busy:loading}}
      style={photo.kind === "file" ? [s.file, { borderColor: colors.line }] : s.fileImage}
    >
      {photo.kind !== "file" ? (
        <View style={{ width: 180, height: 120, alignItems: "center", justifyContent: "center" }}>
          {photo.kind === "image" && <Image
            source={{ uri: photo.uri }} resizeMode="contain" style={StyleSheet.absoluteFill}
            onLoad={() => setResolved(prev => prev && prev === resolved ? { ...prev, decoded: true } : prev)}
            onError={() => setResolved(prev => prev && prev === resolved ? { ...prev, photo: { kind: "unavailable" } } : prev)}
          />}
          {loading && <ActivityIndicator color={colors.green} />}
          {photo.kind === "unavailable" && <>
            <ImageOff color={colors.muted} size={20} />
            <Text style={{ color: colors.text, marginTop: 4 }}>预览不可用</Text>
          </>}
        </View>
      ) : (
        <>
          <FileText size={16} color={colors.green} style={{ flexShrink: 0 }} />
          <Text style={{ color: colors.green, flexShrink: 1, minWidth: 0, lineHeight: 20 }}>{file.name}</Text>
        </>
      )}
    </TouchButton>
  );
}
function Question({ q, colors, disabled, onOpen, onAnswer }: any) {
  const [answer, setAnswer] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  return (
    <View
      style={[
        s.card,
        { backgroundColor: colors.panel, borderColor: colors.line },
      ]}
    >
      <Text style={[s.title, { color: colors.text }]}>{q.question}</Text>
      {onOpen && <TouchButton onPress={onOpen} accessibilityRole="button">
        <Text style={{color: colors.green}}>原会话</Text>
      </TouchButton>}
      <TextInput
        accessibilityLabel="回答问题"
        editable={!disabled}
        multiline
        value={answer}
        onChangeText={setAnswer}
        style={[s.search, { color: colors.text, borderColor: colors.line }]}
      />
      <TouchButton
        accessibilityRole="button"
        disabled={disabled || busy || !answer.trim()}
        onPress={() => {
          setBusy(true);
          void onAnswer(answer)
            .catch((e: any) => setError(errorText(e)))
            .finally(() => setBusy(false));
        }}
        style={s.button}
      >
        <Text style={{ color: colors.green }}>发送回答</Text>
      </TouchButton>
      {error && <Text style={{ color: colors.muted }}>{error}</Text>}
    </View>
  );
}
export default function App() {
  return (
    <SafeAreaProvider>
      <AppBody />
    </SafeAreaProvider>
  );
}
const s = StyleSheet.create({
  safe: { flex: 1 },
  pairingProgress: {
    flexGrow: 1,
    alignItems: "center",
    paddingHorizontal: 24,
    paddingTop: 16,
    paddingBottom: 12,
  },
  pairingDetails: {
    flex: 1,
    width: "100%",
    maxWidth: 432,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingBottom: 24,
  },
  pairingSymbol: {
    width: 76,
    height: 76,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 6,
  },
  pairingCode: {
    fontSize: 34,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
    letterSpacing: 3,
    textAlign: "center",
    marginVertical: 8,
  },
  pairingActions: { width: "100%", maxWidth: 432, gap: 4 },
  pairingConfirm: {
    minHeight: 56,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  pairingActionText: { fontSize: 17, fontWeight: "600" },
  pairingCancel: { minHeight: 44, alignItems: "center", justifyContent: "center" },
  scanShade: {
    zIndex: 1,
    elevation: 1,
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  scanShadeTop: { flex: 1, backgroundColor: "#0009" },
  scanMiddle: { height: 252, flexDirection: "row" },
  scanShadeSide: { flex: 1, backgroundColor: "#0009" },
  scanShadeBottom: { flex: 1, backgroundColor: "#0009" },
  scanTarget: { width: 252, height: 252 },
  scanCorner: {
    position: "absolute",
    width: 34,
    height: 34,
    borderColor: "#e3faf4",
  },
  scanTopLeft: {
    top: 0,
    left: 0,
    borderTopWidth: 4,
    borderLeftWidth: 4,
    borderTopLeftRadius: 18,
  },
  scanTopRight: {
    top: 0,
    right: 0,
    borderTopWidth: 4,
    borderRightWidth: 4,
    borderTopRightRadius: 18,
  },
  scanBottomLeft: {
    bottom: 0,
    left: 0,
    borderBottomWidth: 4,
    borderLeftWidth: 4,
    borderBottomLeftRadius: 18,
  },
  scanBottomRight: {
    bottom: 0,
    right: 0,
    borderBottomWidth: 4,
    borderRightWidth: 4,
    borderBottomRightRadius: 18,
  },
  scanChrome: {
    zIndex: 2,
    elevation: 2,
    flex: 1,
    justifyContent: "space-between",
  },
  scanHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 18,
    paddingTop: 8,
  },
  scanClose: {
    height: 44,
    width: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#ffffff22",
  },
  scanInstruction: { position: "absolute", top: "21%", left: 20, right: 20 },
  scanFooter: {
    alignItems: "center",
    paddingHorizontal: 30,
    paddingBottom: 18,
  },
  scanTorch: {
    height: 50,
    width: 50,
    borderRadius: 25,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#ffffff22",
  },
  header: {
    minHeight: 76,
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  compactHeader: { paddingHorizontal: 10, gap: 6, minHeight: 64, paddingVertical: 8 },
  brand: { fontSize: 23, fontWeight: "700", letterSpacing: -0.8 },
  ambient: {
    position: "absolute",
    width: 360,
    height: 360,
    borderRadius: 180,
    top: -200,
    right: -100,
    opacity: 0.4,
  },
  circleControl: { borderRadius: 24 },
  iconControl: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  headerDot: { position: "absolute", top: 5, right: 5, width: 10, height: 10, borderRadius: 5, borderWidth: 1 },
  createMember: { borderRadius: 16 },
  assistantRow: { minHeight: 62, paddingHorizontal: 14, paddingVertical: 10 },
  conversationBody: { flex: 1 },
  conversationColumn: { width: "100%", maxWidth: 680, alignSelf: "center" },
  conversationNotice: { paddingHorizontal: 16, paddingVertical: 6 },
  timeline: { padding: 16 },
  emptyTimeline: { flexGrow: 1, justifyContent: "center" },
  historyEmpty: { alignItems: "center", gap: 10, paddingVertical: 20 },
  directoryNotice: { flexDirection:"row", gap:10, alignItems:"center", marginHorizontal:18, marginBottom:10, padding:14, borderRadius:16 },
  commandPreview: { padding:12, borderRadius:12, marginVertical:10, gap:4 },
  historyLoading: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 10 },
  replyProgress: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 20, paddingVertical: 7 },
  attentionCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 22,
    marginBottom: 6,
  },
  connectionNotice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 16,
  },
  homeHeading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 18,
    paddingBottom: 10,
  },
  homeTitle: {
    fontSize: 32,
    lineHeight: 41,
    fontWeight: "600",
    letterSpacing: -1,
  },
  searchBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    borderRadius: 20,
  },
  roomCard: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 24,
    marginBottom: 10,
    paddingRight: 5,
  },
  roomDirectory: { flex: 1, width: "100%", maxWidth: 900, alignSelf: "center" },
  headerTitle: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 },
  roomTarget: { borderRadius: 22, flex: 1, minHeight: 68, paddingVertical: 10, paddingLeft: 14, flexDirection: "row", gap: 12, alignItems: "center" },
  pinnedSection: { gap: 7, marginBottom: 9 },
  pinnedGrid: { flexDirection: "row", flexWrap: "wrap", marginHorizontal: -4 },
  pinnedCell: { paddingHorizontal: 4, paddingBottom: 8 },
  pinnedCard: { borderRadius: 16, flex: 1 },
  pinnedTarget: { borderRadius: 16, alignItems: "center", justifyContent: "center", gap: 6, padding: 8, minHeight: 84 },
  pinnedOptions: { position: "absolute", top: 0, right: 0 },
  pinnedUnread: { position: "absolute", left: 8, top: 8 },
  welcome: {
    flexGrow: 1,
    paddingHorizontal: 30,
    paddingTop: 34,
    paddingBottom: 30,
  },
  eyebrow: {
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 2,
    marginBottom: 16,
  },
  welcomeTitle: {
    fontSize: 38,
    lineHeight: 49,
    fontWeight: "600",
    letterSpacing: -1.5,
  },
  welcomeCopy: { fontSize: 16, lineHeight: 26, marginTop: 18 },
  pairIllustration: {
    height: 240,
    alignItems: "center",
    justifyContent: "center",
    marginVertical: 12,
  },
  computerSketch: {
    width: 210,
    height: 160,
    borderWidth: 1,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    transform: [{ rotate: "-6deg" }],
  },
  sketchDots: {
    position: "absolute",
    top: 12,
    left: 14,
    flexDirection: "row",
    gap: 4,
  },
  sketchDot: { width: 4, height: 4, borderRadius: 2 },
  sketchLine: { width: 100, height: 5, borderRadius: 3, marginTop: 10 },
  phoneSketch: {
    position: "absolute",
    width: 94,
    height: 135,
    right: 16,
    bottom: 18,
    borderRadius: 25,
    alignItems: "center",
    justifyContent: "center",
    transform: [{ rotate: "10deg" }],
  },
  primaryAction: {
    minHeight: 58,
    borderRadius: 30,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
  },
  artifactCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 18,
    padding: 14,
    marginTop: 12,
    minWidth: 230,
    maxWidth: "100%",
  },
  attachmentActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    padding: 12,
    marginHorizontal: 16,
    borderRadius: 22,
    marginBottom: 10,
  },
  title: { fontSize: 16, fontWeight: "600", lineHeight: 23 },
  caption: { fontSize: 12, lineHeight: 19 },
  sectionTitle: { fontSize: 22, fontWeight: "600", marginBottom: 20 },
  button: {
    minHeight: 44,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 20,
    paddingHorizontal: 12,
    paddingVertical: 7,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  search: {
    margin: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    padding: 12,
    fontSize: 15,
  },
  row: {
    padding: 16,
    minHeight: 82,
    flexDirection: "row",
    alignItems: "center",
    gap: 13,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  dot: { width: 7, height: 7, borderRadius: 4 },
  empty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    paddingBottom: 80,
  },
  page: { padding: 24, paddingBottom: 120 },
  card: {
    padding: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 18,
    marginBottom: 14,
  },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 16 },
  tabs: {
    position: "absolute",
    bottom: 14,
    left: 24,
    right: 24,
    flexDirection: "row",
    padding: 7,
    borderRadius: 38,
    shadowColor: "#112e28",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.08,
    shadowRadius: 20,
    elevation: 4,
  },
  tab: {
    flex: 1,
    flexDirection: "row",
    gap: 7,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 52,
    borderRadius: 30,
  },
  message: {
    maxWidth: "100%",
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  messageRow: { flexDirection: "row", alignItems: "flex-start", gap: 7, marginVertical: 7 },
  userMessageRow: { flexDirection: "row-reverse" },
  messageColumn: { flex: 1, minWidth: 0, alignItems: "flex-start" },
  userMessageColumn: { alignItems: "flex-end" },
  richMessage: { width: "100%", minWidth: 0 },
  briefSummary: { gap: 5 },
  fileImage: {
    alignSelf: "flex-start",
    marginTop: 10,
  },
  file: {
    flexDirection: "row",
    minHeight: 44,
    alignItems: "center",
    gap: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 13,
    padding: 9,
    marginTop: 10,
  },
  composer: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 5,
    marginHorizontal: 10,
    marginBottom: 8,
    padding: 7,
    borderRadius: 30,
  },
  input: {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: 7,
    paddingVertical: 8,
    fontSize: 16,
    minHeight: 44,
  },
  send: {
    height: 44,
    width: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  pending: {
    paddingHorizontal: 16,
    paddingVertical: 7,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  error: { padding: 12, margin: 10, borderRadius: 12 },
  latest: {
    position: "absolute",
    bottom: 12,
    right: 18,
    borderWidth: StyleSheet.hairlineWidth,
    minWidth: 44,
    height: 44,
    flexDirection: "row",
    paddingHorizontal: 10,
    gap: 4,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  mentions: {
    flexGrow: 0,
    marginHorizontal: 15,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 15,
    padding: 4,
  },
  mention: { paddingHorizontal: 12, paddingVertical: 10, minHeight: 44, justifyContent: "center" },
  linkInput: {
    minHeight: 52,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    padding: 14,
    marginVertical: 16,
    fontSize: 16,
  },
});
