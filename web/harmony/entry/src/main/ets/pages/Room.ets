import { abilityAccessCtrl, common, Permissions } from '@kit.AbilityKit';
import { webview } from '@kit.ArkWeb';
import { picker } from '@kit.CoreFileKit';
@Entry
@Component
struct Room {
  controller: webview.WebviewController = new webview.WebviewController();
  build() {
    Column() {
      Web({ src: $rawfile('web/index.html'), controller: this.controller })
        .javaScriptAccess(true)
        .domStorageAccess(true)
        .onPermissionRequest(async (event) => {
          const request = event.request;
          const origin = request.getOrigin();
          const audio = ProtectedResourceType.AUDIO_CAPTURE;
          const video = ProtectedResourceType.VIDEO_CAPTURE;
          const resources = request.getAccessibleResource().filter((r: string) => r === audio || r === video);
          if ((!origin.startsWith('resource://') && !origin.startsWith('file://')) ||
              resources.length === 0) {
            request.deny();
            return;
          }
          try {
            const context = getContext(this) as common.UIAbilityContext;
            const permissions: Permissions[] = resources.map((r: string) => r === audio ? 'ohos.permission.MICROPHONE' : 'ohos.permission.CAMERA');
            const result = await abilityAccessCtrl.createAtManager()
              .requestPermissionsFromUser(context, permissions);
            const granted = resources.filter((r: string, i: number) => result.authResults[i] === 0);
            if (granted.length > 0) {
              request.grant(granted);
              return;
            }
          } catch {
            // An unavailable permission service leaves capture disabled.
          }
          request.deny();
        })
        // <input type="file"> 在 ArkWeb 里需要应用自己拉起文件选择器，否则上传封面/视频没有反应
        .onShowFileSelector((event) => {
          const options = new picker.DocumentSelectOptions();
          options.maxSelectNumber = 1;
          options.fileSuffixFilters = ['图片|.png,.jpg,.jpeg,.webp', '视频|.mp4,.mkv'];
          const documentPicker = new picker.DocumentViewPicker(getContext(this));
          documentPicker.select(options).then((uris: Array<string>) => {
            event.result.handleFileList(uris ?? []);
          }).catch(() => {
            event.result.handleFileList([]);
          });
          return true;
        })
        .width('100%')
        .height('100%')
    }
  }
}
