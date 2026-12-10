#include <libheif/heif.h>
#include <stdio.h>
#include <string.h>

int main(void) {
    const heif_decoder_descriptor *decoders[2];
    const heif_encoder_descriptor *encoders[2];
    if (heif_init(NULL).code != heif_error_Ok ||
        heif_get_decoder_descriptors(heif_compression_undefined, decoders, 2) != 1 ||
        strcmp(heif_decoder_descriptor_get_id_name(decoders[0]), "ffmpeg") != 0 ||
        !heif_have_decoder_for_format(heif_compression_HEVC) ||
        // libheif always registers its internal alpha-mask writer.
        heif_get_encoder_descriptors(heif_compression_undefined, NULL, encoders, 2) != 1 ||
        strcmp(heif_encoder_descriptor_get_id_name(encoders[0]), "mask") != 0) {
        fputs("Expected only the built-in FFmpeg decoder with HEVC support\n", stderr);
        return 1;
    }
    heif_deinit();
    return 0;
}
