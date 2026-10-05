// src/utils/pushCleanup.js
// 로그아웃·탈퇴 시 이 기기의 푸시 토큰을 정리한다.
// 정리하지 않으면 같은 기기로 다른 사람이 로그인했을 때 이전 사용자 앞으로 온 알림(댓글 내용 등)이 보인다.
import { Capacitor } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';
import { doc, deleteDoc } from 'firebase/firestore';
import { db } from '../firebase';

const rawAppId = typeof __app_id !== 'undefined' ? __app_id : 'odok-app-default';
const appId = rawAppId.replace(/\//g, '_');

export const clearPushToken = async (uid) => {
  if (uid) {
    await deleteDoc(doc(db, 'artifacts', appId, 'users', uid, 'fcm_tokens', 'device')).catch(() => {});
  }
  if (Capacitor.isNativePlatform()) {
    await PushNotifications.unregister().catch(() => {});
  }
};
