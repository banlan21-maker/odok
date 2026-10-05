// src/utils/admobService.js
import { AdMob, RewardAdPluginEvents } from '@capacitor-community/admob';
import { Capacitor } from '@capacitor/core';

// 구글이 제공하는 '보상형 광고' 공식 테스트 ID (절대 변경 금지)
const TEST_AD_UNIT_ID_ANDROID = 'ca-app-pub-3940256099942544/5224354917';
const TEST_AD_UNIT_ID_IOS = 'ca-app-pub-3940256099942544/1712485313';

// 실제 ID
const REAL_AD_UNIT_ID_ANDROID = 'ca-app-pub-9517850144901016/2220729686';

export const initializeAdMob = async () => {
    if (!Capacitor.isNativePlatform()) return;

    try {
        await AdMob.initialize({
            requestTrackingAuthorization: true,
            initializeForTesting: false,
        });
    } catch {
        // AdMob 초기화 실패 시 광고 없이 계속 진행
    }
};

export const showRewardVideoAd = async (onReward, onError) => {
    // 1. 웹 환경: 실제 광고가 없으므로 운영 웹에서는 보상 불가 (개발 모드에서만 테스트 보상)
    if (!Capacitor.isNativePlatform()) {
        if (!import.meta.env.DEV) {
            if (onError) onError('광고 보상은 오독오독 앱에서만 받을 수 있어요.');
            return;
        }
        const confirmed = window.confirm('[테스트] 광고를 시청하시겠습니까?\n(확인을 누르면 2초 뒤 보상이 지급됩니다)');
        if (confirmed) {
            setTimeout(() => {
                onReward();
                alert('🎉 광고 시청 보상이 지급되었습니다!');
            }, 2000);
        } else {
            if (onError) onError('광고 시청을 취소했습니다.');
        }
        return;
    }

    // 2. 모바일 앱 환경: 실제 광고 송출
    try {
        const isIOS = Capacitor.getPlatform() === 'ios';
        const adId = isIOS ? TEST_AD_UNIT_ID_IOS : REAL_AD_UNIT_ID_ANDROID;

        // 기존 리스너 제거 (메모리 누수 방지)
        await AdMob.removeAllListeners();

        // 콜백은 광고 1회당 한 번만 (보상 후 닫힘 이벤트가 또 오므로)
        let settled = false;
        const finish = (fn, arg) => {
            if (settled) return;
            settled = true;
            if (fn) fn(arg);
        };

        // 광고 로드 리스너
        AdMob.addListener(RewardAdPluginEvents.Loaded, () => {
            AdMob.showRewardVideoAd().catch(() => finish(onError, '광고를 표시하지 못했습니다.'));
        });

        // 보상 지급 리스너
        AdMob.addListener(RewardAdPluginEvents.Rewarded, () => {
            finish(onReward);
        });

        // 보상 없이 닫음 → 호출부가 로딩 상태를 풀 수 있게 반드시 알린다 (없으면 화면이 멈춤)
        AdMob.addListener(RewardAdPluginEvents.Dismissed, () => {
            finish(onError, '광고를 끝까지 보셔야 보상을 받을 수 있어요.');
        });

        // 광고 실패 리스너
        AdMob.addListener(RewardAdPluginEvents.FailedToLoad, () => {
            finish(onError, '광고를 불러오는데 실패했습니다.');
        });
        AdMob.addListener(RewardAdPluginEvents.FailedToShow, () => {
            finish(onError, '광고를 표시하지 못했습니다.');
        });

        // 광고 요청
        await AdMob.prepareRewardVideoAd({
            adId: adId,
        });

    } catch {
        if (onError) onError('광고 시스템 오류가 발생했습니다.');
    }
};
