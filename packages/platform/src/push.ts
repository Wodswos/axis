import { Capacitor } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';

export const pushSupported = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('PushNotifications');
export const mobilePlatform = () => Capacitor.getPlatform();
export interface PushAction { kind?: string; ownerId: string; notificationId?: number; taskId?: string; agentId?: string; key?: string }
export async function listenPush(options: { register: (token: string, provider: 'apns' | 'fcm') => void; open: (action: PushAction) => void; received: (action: PushAction) => void; error: (message: string) => void }): Promise<() => void> {
  if (!pushSupported()) return () => {};
  const handles: { remove(): Promise<void> }[] = [];
  const action = (data: Record<string, unknown>): PushAction | null => typeof data.ownerId === 'string' ? { ownerId: data.ownerId, kind: typeof data.kind === 'string' ? data.kind : undefined, notificationId: Number(data.notificationId) || undefined, taskId: typeof data.taskId === 'string' ? data.taskId : undefined, agentId: typeof data.agentId === 'string' ? data.agentId : undefined, key: typeof data.key === 'string' ? data.key : undefined } : null;
  try {
    handles.push(await PushNotifications.addListener('registration', token => options.register(token.value, Capacitor.getPlatform() === 'ios' ? 'apns' : 'fcm')));
    handles.push(await PushNotifications.addListener('registrationError', () => options.error('系统推送注册失败，请检查签名配置或网络。')));
    handles.push(await PushNotifications.addListener('pushNotificationActionPerformed', event => { const value = action(event.notification.data ?? {}); if (value) options.open(value); }));
    handles.push(await PushNotifications.addListener('pushNotificationReceived', event => { const value = action(event.data ?? {}); if (value) options.received(value); }));
    if (Capacitor.getPlatform() === 'android') await PushNotifications.createChannel({ id: 'axis-agent', name: 'Agent 进展', importance: 4, visibility: 0 });
    if ((await PushNotifications.checkPermissions()).receive === 'granted') await PushNotifications.register();
    return () => { for (const handle of handles) void handle.remove(); };
  } catch (error) { for (const handle of handles) void handle.remove(); throw error; }
}
export async function requestPushPermission(): Promise<void> {
  if (!pushSupported()) return;
  if ((await PushNotifications.requestPermissions()).receive === 'granted') await PushNotifications.register();
}
