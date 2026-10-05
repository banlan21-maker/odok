import { useState, useEffect } from 'react';
import {
  collection, doc, setDoc, deleteDoc, onSnapshot, serverTimestamp
} from 'firebase/firestore';
import { db } from '../firebase';

const rawAppId = typeof __app_id !== 'undefined' ? __app_id : 'odok-app-default';
const appId = rawAppId.replace(/\//g, '_');

export const useFollows = ({ user }) => {
  const [follows, setFollows] = useState({}); // { [authorId]: { followedAt, nickname, profileImageUrl } }

  // 팔로우 컬렉션 구독
  useEffect(() => {
    if (!user) {
      setFollows({});
      return;
    }
    const followsRef = collection(db, 'artifacts', appId, 'users', user.uid, 'follows');
    const unsub = onSnapshot(followsRef, (snap) => {
      const data = {};
      snap.docs.forEach(d => { data[d.id] = d.data(); });
      setFollows(data);
    }, (err) => {
      console.warn('[팔로우] 구독 오류:', err);
    });
    return () => unsub();
  }, [user]);

  // 신작 실시간 감지 (books 변경 시 팔로우 작가 신작 체크)
  const followAuthor = async (authorId, authorNickname, profileImageUrl) => {
    if (!user || user.uid === authorId) return false;
    try {
      const followRef = doc(db, 'artifacts', appId, 'users', user.uid, 'follows', authorId);
      await setDoc(followRef, {
        followedAt: serverTimestamp(),
        nickname: authorNickname || '익명',
        profileImageUrl: profileImageUrl || null
      });
      return true;
    } catch (err) {
      console.error('[팔로우] 팔로우 실패:', err);
      return false;
    }
  };

  const unfollowAuthor = async (authorId) => {
    if (!user) return false;
    try {
      const followRef = doc(db, 'artifacts', appId, 'users', user.uid, 'follows', authorId);
      await deleteDoc(followRef);
      return true;
    } catch (err) {
      console.error('[팔로우] 언팔로우 실패:', err);
      return false;
    }
  };

  const isFollowing = (authorId) => !!follows[authorId];

  return { follows, followAuthor, unfollowAuthor, isFollowing };
};
