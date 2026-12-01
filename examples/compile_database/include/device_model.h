#ifndef STRUCT_GRAPH_DEVICE_MODEL_H
#define STRUCT_GRAPH_DEVICE_MODEL_H

#ifndef CONFIG_GRAPH_PORTS
#error Build configuration header was not loaded
#endif

struct model_bus { unsigned int id; };

struct model_driver {
    unsigned char enabled;
    struct model_bus *bus;
#ifdef CONFIG_GRAPH_EXTENDED
    unsigned long feature_mask;
#endif
    unsigned int ports[CONFIG_GRAPH_PORTS];
};

#endif
