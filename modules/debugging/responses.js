const ORTB_NATIVE_ASSET_TYPES = ['img', 'video', 'link', 'data', 'title'];

function getSlotDivid(adUnitCode) {
  const slot = window.googletag?.pubads?.()?.getSlots?.()?.find?.((slot) => {
    return slot.getAdUnitPath() === adUnitCode || slot.getSlotElementId() === adUnitCode;
  });
  return slot?.getSlotElementId();
}

export default function ({ Renderer, BANNER, NATIVE, VIDEO, utils = {} }) {
  // The terms a value made from others carries, where core handed the means.
  const sizeTerms = (bidResponse) => [...(utils.derivedTermsOf?.(bidResponse, 'width') ?? []), ...(utils.derivedTermsOf?.(bidResponse, 'height') ?? [])];
  const label = (container, key, terms) => utils.labelDerived?.(container, key, terms);
  return {
    [BANNER]: (bid, bidResponse) => {
      if (!bidResponse.hasOwnProperty('ad') && !bidResponse.hasOwnProperty('adUrl')) {
        let [size, repeat] = (bidResponse.width ?? bidResponse.wratio) < (bidResponse.height ?? bidResponse.hratio) ? [bidResponse.width, 'repeat-y'] : [bidResponse.height, 'repeat-x'];
        size = size == null ? '100%' : `${size}px`;
        bidResponse.ad = `<html><body><div style="display: inline-block; height: ${bidResponse.height == null ? '100%' : bidResponse.height + 'px'}; width: ${bidResponse.width == null ? '100%' : bidResponse.width + 'px'}; background-image: url(https://vcdn.adnxs.com/p/creative-image/27/c0/52/67/27c05267-5a6d-4874-834e-18e218493c32.png); background-size: ${size}; background-repeat: ${repeat}"></div></body></html>`;
        label(bidResponse, 'ad', sizeTerms(bidResponse));
      }
    },
    [VIDEO]: (bid, bidResponse) => {
      if (!bidResponse.hasOwnProperty('vastXml') && !bidResponse.hasOwnProperty('vastUrl')) {
        bidResponse.vastXml = '<?xml version="1.0" encoding="UTF-8"?><VAST version="3.0"><Ad><InLine><AdSystem>GDFP</AdSystem><AdTitle>Demo</AdTitle><Description><![CDATA[Demo]]></Description><Creatives><Creative><Linear ><Duration>00:00:11</Duration><VideoClicks><ClickThrough><![CDATA[https://prebid.org/]]></ClickThrough></VideoClicks><MediaFiles><MediaFile delivery="progressive" width="640" height="360" type="video/mp4" scalable="true" maintainAspectRatio="true"><![CDATA[https://s3.amazonaws.com/files.prebid.org/creatives/PrebidLogo.mp4]]></MediaFile></MediaFiles></Linear></Creative></Creatives></InLine></Ad></VAST>';
        bidResponse.renderer = Renderer.install({
          url: 'https://cdn.jwplayer.com/libraries/l5MchIxB.js',
        });
        bidResponse.renderer.setRender(function (bid, doc) {
          const parentId = getSlotDivid(bid.adUnitCode) ?? bid.adUnitCode;
          const div = doc.createElement('div');
          div.id = `${parentId}-video-player`;
          doc.getElementById(parentId).appendChild(div);
          // A size that carries terms comes from the bid the renderer is
          // handed, its version, so the player gets it only where allowed.
          const sizeOf = (key) => sizeTerms(bidResponse).length > 0 ? bid[key] : bidResponse[key];
          const player = window.jwplayer(div.id).setup({
            debug: true,
            width: sizeOf('width'),
            height: sizeOf('height'),
            advertising: {
              client: 'vast',
              outstream: true,
              endstate: 'close'
            },
          });
          player.on('ready', async function () {
            if (bid.vastUrl) {
              player.loadAdTag(bid.vastUrl);
            } else {
              player.loadAdXml(bid.vastXml);
            }
          });
        });
      }
    },
    [NATIVE]: (bid, bidResponse) => {
      if (!bidResponse.hasOwnProperty('native')) {
        bidResponse.native = {
          ortb: {
            link: {
              url: 'https://www.link.example',
              clicktrackers: ['https://impression.example']
            },
            assets: bid.nativeOrtbRequest.assets.map(mapDefaultNativeOrtbAsset)
          }
        };
        label(bidResponse, 'native', utils.termsAt?.(bid, 'nativeOrtbRequest') ?? []);
      }
    }
  };

  function mapDefaultNativeOrtbAsset(asset) {
    const assetType = ORTB_NATIVE_ASSET_TYPES.find(type => asset.hasOwnProperty(type));
    switch (assetType) {
      case 'img':
        return {
          ...asset,
          img: {
            type: 3,
            w: 600,
            h: 500,
            url: 'https://vcdn.adnxs.com/p/creative-image/27/c0/52/67/27c05267-5a6d-4874-834e-18e218493c32.png',
          }
        };
      case 'video':
        return {
          ...asset,
          video: {
            vasttag: '<?xml version="1.0" encoding="UTF-8"?><VAST version="3.0"><Ad><InLine><AdSystem>GDFP</AdSystem><AdTitle>Demo</AdTitle><Description><![CDATA[Demo]]></Description><Creatives><Creative><Linear ><Duration>00:00:11</Duration><VideoClicks><ClickThrough><![CDATA[https://prebid.org/]]></ClickThrough></VideoClicks><MediaFiles><MediaFile delivery="progressive" width="640" height="360" type="video/mp4" scalable="true" maintainAspectRatio="true"><![CDATA[https://s3.amazonaws.com/files.prebid.org/creatives/PrebidLogo.mp4]]></MediaFile></MediaFiles></Linear></Creative></Creatives></InLine></Ad></VAST>'
          }
        };
      case 'data': {
        return {
          ...asset,
          data: {
            value: '5 stars'
          }
        };
      }
      case 'title': {
        return {
          ...asset,
          title: {
            text: 'Prebid Native Example'
          }
        };
      }
    }
  }
}
